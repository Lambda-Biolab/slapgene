import { readFileSync } from "node:fs";

import {
  appendSnapshotEvent,
  createRootHistory,
  diagnostic,
  parseHistoryGraph,
  parseLoadResult,
  type Diagnostic,
  type DocumentRepository,
  type HistoryGraph,
  type MoleculeDocument,
  type Timestamp,
} from "@slapgene/core";
import {
  createDocumentRepository,
  createProjectFile,
  historyFingerprint,
  parseSnapGeneDna,
  PROJECT_CAPABILITIES,
  writeProjectFile,
  type DocumentRepositoryOptions,
} from "@slapgene/formats";
import { describe, expect, it } from "vitest";

import { bindingForBytes } from "../../src/main/durable-export";
import {
  createDocumentService,
  type DocumentDialogPort,
  type DocumentFilePort,
  type DocumentIdPort,
  type DocumentService,
  type DocumentServicePorts,
  type RecoveryIndexPort,
} from "../../src/main/document-service";
import { DOCUMENT_FORMAT_IDS, type DocumentOpenSuccess } from "../../src/shared/ipc";

const NOW = "2026-01-02T03:04:05.000Z" as Timestamp;
const PROJECT_ID = "hv12-desktop-history-project";
const DOCUMENT_ID = "hv12-desktop-history-document";
const PROJECT_PATH = "/virtual/input/hv12-history.sdna";
const FIXTURE_URL = new URL(
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
  import.meta.url,
);
const FIXTURE_BYTES = new Uint8Array(readFileSync(FIXTURE_URL));

class MemoryFiles implements DocumentFilePort {
  readonly files = new Map<string, Uint8Array>();
  readonly writes: string[] = [];

  seed(path: string, bytes: Uint8Array): void {
    this.files.set(path, new Uint8Array(bytes));
  }

  readFile(path: string): Uint8Array {
    const bytes = this.files.get(path);
    if (bytes === undefined) throw new Error(`ENOENT: ${path}`);
    return new Uint8Array(bytes);
  }

  statSize(path: string): number | null {
    return this.files.get(path)?.byteLength ?? null;
  }

  captureFile(path: string): ReturnType<DocumentFilePort["captureFile"]> {
    const bytes = this.files.get(path);
    if (bytes === undefined) return { status: "missing" };
    return {
      status: "captured",
      bytes: new Uint8Array(bytes),
      binding: bindingForBytes(path, `memory:${path}`, bytes),
    };
  }

  observeTarget(path: string): ReturnType<DocumentFilePort["observeTarget"]> {
    const bytes = this.files.get(path);
    if (bytes === undefined) return { status: "absent", canonicalPath: path };
    return {
      status: "present",
      binding: bindingForBytes(path, `memory:${path}`, bytes),
    };
  }

  writeFile(path: string, bytes: Uint8Array): void {
    this.writes.push(path);
    this.files.set(path, new Uint8Array(bytes));
  }

  fsyncFile(path: string): void {
    if (!this.files.has(path)) throw new Error(`ENOENT: ${path}`);
  }

  fsyncDirectory(): void {}

  rename(from: string, to: string): void {
    const bytes = this.files.get(from);
    if (bytes === undefined) throw new Error(`ENOENT: ${from}`);
    this.files.set(to, bytes);
    this.files.delete(from);
  }

  remove(path: string): void {
    this.files.delete(path);
  }

  link(from: string, to: string): void {
    const bytes = this.files.get(from);
    if (bytes === undefined) throw new Error(`ENOENT: ${from}`);
    if (this.files.has(to)) throw new Error(`EEXIST: ${to}`);
    this.files.set(to, new Uint8Array(bytes));
  }
}

class MemoryIndex implements RecoveryIndexPort {
  text: string | null = null;
  writes = 0;

  readRecoveryIndex(): string | null {
    return this.text;
  }

  writeRecoveryIndex(text: string): void {
    this.writes += 1;
    this.text = text;
  }
}

function unusedDialogs(): DocumentDialogPort {
  return {
    pickOpenPath: async () => null,
    pickSavePath: async () => null,
    pickTsvSavePath: async () => null,
    pickGelFragmentSavePath: async () => null,
    pickFeatureTrackPath: async () => null,
  };
}

function sequentialIds(): DocumentIdPort {
  let counter = 0;
  return {
    documentToken: () => `token-${String(++counter)}`,
    recoveryId: () => `recovery-${String(++counter)}`,
    writeToken: () => `write-${String(++counter)}`,
    collectionId: () => `collection-${String(++counter)}`,
    recentId: () => `recent-${String(++counter)}`,
  };
}

function createService(
  files: MemoryFiles,
  index: MemoryIndex,
  ids: DocumentIdPort,
  createRepository: DocumentServicePorts["createRepository"],
  onOpened?: DocumentServicePorts["onOpened"],
): DocumentService {
  return createDocumentService({
    files,
    dialogs: unusedDialogs(),
    clock: { now: () => NOW },
    userData: index,
    ids,
    createRepository,
    ...(onOpened === undefined ? {} : { onOpened }),
  });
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
    author: "HV12 desktop load test",
  };
}

function historyFixture(): { readonly document: MoleculeDocument; readonly history: HistoryGraph } {
  const parsedDocument = parseSnapGeneDna(FIXTURE_BYTES, {
    documentId: DOCUMENT_ID,
    revision: 0,
    name: "annotated_preservation",
  });
  if (!parsedDocument.ok) {
    throw new Error(
      parsedDocument.diagnostics.map((entry) => entry.message).join("; ") ||
        "SnapGene fixture did not parse",
    );
  }
  const base = parsedDocument.value;
  const clock = historyClock();
  const firstEdit: MoleculeDocument = {
    ...base,
    revision: 1,
    name: `${base.name} edited`,
  };
  const firstHistory = appendSnapshotEvent(createRootHistory(base, clock), {
    inputDocument: base,
    outputDocument: firstEdit,
    label: "Edit",
    parameters: { note: "revision 1" },
    clock,
  });
  const secondEdit: MoleculeDocument = {
    ...firstEdit,
    revision: 2,
    features: firstEdit.features.map((feature, index) =>
      index === 0 ? { ...feature, name: "edited feature" } : feature,
    ),
  };
  const secondHistory = appendSnapshotEvent(firstHistory, {
    inputDocument: firstEdit,
    outputDocument: secondEdit,
    label: "Edit feature",
    parameters: { feature: "edited feature" },
    clock,
  });
  // A validated graph may retain unknown legacy payloads while remaining
  // non-null; attach one so the fixture is a partial valid v2 graph rather than
  // only a bare root.
  const candidate: HistoryGraph = {
    ...secondHistory,
    events: secondHistory.events.map((event) =>
      event.id === secondHistory.currentEventId
        ? {
            ...event,
            legacyBlocks: [
              {
                blockType: "SnapGeneNotes",
                payload: { note: "preserved" },
                diagnostic: diagnostic(
                  "codec.history.preserved-element",
                  "$.history.events[2].legacyBlocks[0]",
                  "Preserved unknown legacy element",
                  "warning",
                ),
              },
            ],
          }
        : event,
    ),
  };
  const validated = parseHistoryGraph(candidate);
  if (!validated.ok) {
    throw new Error(
      validated.diagnostics.map((entry) => entry.message).join("; ") ||
        "History fixture did not validate",
    );
  }
  return { document: secondEdit, history: validated.value };
}

function projectBytesFor(document: MoleculeDocument, history: HistoryGraph): Uint8Array {
  const clock = { now: () => NOW };
  const created = createProjectFile(
    { projectId: PROJECT_ID, documents: [{ document, history }] },
    clock,
  );
  if (!created.ok) {
    throw new Error(created.diagnostics.map((entry) => entry.message).join("; "));
  }
  const written = writeProjectFile(created.value, clock);
  if (!written.ok) {
    throw new Error(written.diagnostics.map((entry) => entry.message).join("; "));
  }
  return written.value;
}

function expectMoleculeOpen(
  opened: Awaited<ReturnType<DocumentService["openPath"]>>,
): DocumentOpenSuccess {
  expect(opened.ok).toBe(true);
  if (!opened.ok) throw new Error(opened.message);
  if ("kind" in opened) throw new Error("expected a molecule document open");
  return opened;
}

describe("desktop History v2 project load", () => {
  it("carries a validated v2 graph through the normal repository load path", async () => {
    const fixture = historyFixture();
    const files = new MemoryFiles();
    files.seed(PROJECT_PATH, projectBytesFor(fixture.document, fixture.history));
    const index = new MemoryIndex();
    const openedPaths: string[] = [];
    const service = createService(files, index, sequentialIds(), createDocumentRepository, (info) =>
      openedPaths.push(info.path),
    );

    const opened = expectMoleculeOpen(await service.openPath(PROJECT_PATH));

    // Two distinct identities: the opaque session token minted for this open
    // and the canonical document id stored inside the project container.
    expect(opened.documentId).toBe("token-1");
    expect(opened.documentId).not.toBe(fixture.document.documentId);
    expect(opened.document.documentId).toBe(DOCUMENT_ID);
    expect(opened.document).toEqual(fixture.document);
    expect(opened.formatId).toBe(DOCUMENT_FORMAT_IDS.opengeneProject);
    expect(opened.history).toEqual(fixture.history);
    expect(parseHistoryGraph(opened.history).ok).toBe(true);
    expect(opened.savedRevision).toBe(fixture.document.revision);
    expect(opened.savedHistoryFingerprint).toBe(historyFingerprint(fixture.history));
    expect(opened.recovered).toBe(false);
    expect(opened.hybridizationPolicy).toBeNull();
    expect(opened.diagnostics).toEqual([]);
    expect(service.sessionInfo(opened.documentId)).toEqual({
      path: PROJECT_PATH,
      name: fixture.document.name,
      formatId: DOCUMENT_FORMAT_IDS.opengeneProject,
    });
    expect(openedPaths).toEqual([PROJECT_PATH]);
    expect(JSON.stringify(opened)).not.toContain(PROJECT_PATH);
    expect(files.writes).toEqual([]);
    expect(index.writes).toBe(1);
  });

  it("forwards repository LoadResult diagnostics with the graph unchanged", async () => {
    const fixture = historyFixture();
    const files = new MemoryFiles();
    files.seed(PROJECT_PATH, projectBytesFor(fixture.document, fixture.history));
    const warnings: readonly Diagnostic[] = [
      diagnostic(
        "codec.history.preserved-element",
        "$.documents[0].history.events[2].legacyBlocks[0]",
        "Preserved unknown legacy element",
        "warning",
      ),
      diagnostic(
        "codec.history.unknown-operation",
        "$.documents[0].history.events[1].operation",
        "Historical operation kept as metadata",
        "warning",
      ),
    ];
    const loaded = parseLoadResult({
      status: "loaded",
      schemaVersion: 1,
      document: fixture.document,
      history: fixture.history,
      savePoint: {
        documentId: fixture.document.documentId,
        revision: fixture.document.revision,
        historyFingerprint: historyFingerprint(fixture.history),
        savedAt: NOW,
        formatId: PROJECT_CAPABILITIES.formatId,
      },
      diagnostics: warnings,
    });
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      throw new Error(loaded.diagnostics.map((entry) => entry.message).join("; "));
    }
    const requestedDocumentIds: string[] = [];
    const repositoryOptions: DocumentRepositoryOptions[] = [];
    const repository: DocumentRepository = {
      capabilities: PROJECT_CAPABILITIES,
      save: async () => {
        throw new Error("save is not used by this open test");
      },
      load: async (documentId) => {
        requestedDocumentIds.push(documentId);
        return loaded.value;
      },
    };
    const index = new MemoryIndex();
    const service = createService(files, index, sequentialIds(), (options) => {
      repositoryOptions.push(options);
      return repository;
    });

    const opened = expectMoleculeOpen(await service.openPath(PROJECT_PATH));

    expect(opened.documentId).toBe("token-1");
    expect(opened.documentId).not.toBe(fixture.document.documentId);
    expect(opened.document.documentId).toBe(DOCUMENT_ID);
    expect(opened.document).toEqual(fixture.document);
    expect(opened.formatId).toBe(DOCUMENT_FORMAT_IDS.opengeneProject);
    expect(opened.history).toEqual(fixture.history);
    expect(parseHistoryGraph(opened.history).ok).toBe(true);
    expect(opened.diagnostics).toEqual(warnings);
    expect(opened.savedRevision).toBe(fixture.document.revision);
    expect(opened.savedHistoryFingerprint).toBe(historyFingerprint(fixture.history));
    expect(opened.recovered).toBe(false);
    expect(requestedDocumentIds).toEqual([DOCUMENT_ID]);
    expect(repositoryOptions.map((options) => options.formatId)).toEqual([
      DOCUMENT_FORMAT_IDS.opengeneProject,
    ]);
    expect(service.sessionInfo(opened.documentId)).toEqual({
      path: PROJECT_PATH,
      name: fixture.document.name,
      formatId: DOCUMENT_FORMAT_IDS.opengeneProject,
    });
    expect(index.writes).toBe(1);
  });
});
