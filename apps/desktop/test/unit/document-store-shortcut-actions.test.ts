import { moleculeDocumentFromDraft, type Feature, type MoleculeDocument } from "@slapgene/core";
import type { AdapterSelection, OveSurfaceHandle } from "@slapgene/ove-adapter";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentStore } from "../../src/renderer/src/document-store";
import { surfaceIdFor } from "../../src/renderer/src/layout";
import { historyFingerprint } from "../../src/shared/history-fingerprint";
import type {
  DocumentFormatId,
  DocumentOpenSuccess,
  DocumentSavePayload,
  SlapGeneBridge,
} from "../../src/shared/ipc";

const TIMESTAMP = "2026-02-03T04:05:06.000Z";

function dnaDocument(
  documentId: string,
  name: string,
  overrides: Partial<MoleculeDocument> = {},
): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId,
    name,
    molecule: "dna",
    topology: "linear",
    residues: "ACGTACGT",
    ...overrides,
  });
}

function descriptor(
  document: MoleculeDocument,
  token: string,
  savedRevision: number | null = 0,
  formatId: DocumentFormatId = "genbank",
): DocumentOpenSuccess {
  return {
    ok: true,
    documentId: token,
    formatId,
    document,
    history: null,
    savedRevision,
    savedHistoryFingerprint: null,
    recovered: false,
    diagnostics: [],
  };
}

interface BridgeDoubles {
  readonly inspectRecords: ReturnType<typeof vi.fn>;
  readonly closeDocument: ReturnType<typeof vi.fn>;
  readonly saveDocument: ReturnType<typeof vi.fn>;
}

function makeBridge(
  opened: readonly DocumentOpenSuccess[],
  overrides: Partial<BridgeDoubles> = {},
): BridgeDoubles {
  let next = 0;
  const doubles: BridgeDoubles = {
    inspectRecords: vi.fn(async () => {
      const response = opened[next];
      next += 1;
      return response ?? { ok: false as const, code: "cancelled" as const, message: "cancelled" };
    }),
    closeDocument: vi.fn(async () => ({ ok: true as const })),
    saveDocument: vi.fn(async (payload: DocumentSavePayload) => ({
      ok: true as const,
      documentId: payload.documentId,
      formatId: "genbank" as const,
      revision: payload.document.revision,
      savedRevision: payload.document.revision,
      savedHistoryFingerprint: historyFingerprint(payload.history),
      savedAt: TIMESTAMP,
      diagnostics: [],
    })),
    ...overrides,
  };
  return doubles;
}

function installBridge(doubles: BridgeDoubles): void {
  vi.stubGlobal("window", { slapgene: doubles as unknown as SlapGeneBridge });
}

async function openStore(
  documents: readonly DocumentOpenSuccess[],
  overrides: Partial<BridgeDoubles> = {},
): Promise<{ readonly store: DocumentStore; readonly doubles: BridgeDoubles }> {
  const doubles = makeBridge(documents, overrides);
  installBridge(doubles);
  const store = new DocumentStore();
  for (const _response of documents) await store.openDocument();
  return { store, doubles };
}

function workspaceOf(store: DocumentStore) {
  const workspace = store.currentWorkspace();
  if (workspace === null) throw new Error("workspace was not built");
  return workspace;
}

function editDocument(store: DocumentStore, documentId: string): void {
  const result = workspaceOf(store).submitOperation(documentId, `${documentId}::sequence`, {
    kind: "insert",
    at: { kind: "caret", start: 0, end: 0 },
    residues: "GG",
  });
  expect(result.status).toBe("accepted");
  store.refresh(true);
}

function mountSurface(
  store: DocumentStore,
  documentId: string,
  panel: "map" | "sequence" = "map",
): {
  readonly surfaceId: string;
  readonly drawn: (AdapterSelection | null)[];
  readonly revealCount: () => number;
  readonly detach: () => void;
} {
  const workspace = workspaceOf(store);
  const surfaceId = surfaceIdFor(documentId, panel);
  const drawn: (AdapterSelection | null)[] = [];
  let reveals = 0;
  const handle = {
    documentId,
    surfaceId,
    editorName: surfaceId,
    setViewSelection(selection: AdapterSelection | null): void {
      drawn.push(selection);
      if (selection === null) {
        workspace.clearSelection(documentId, surfaceId);
      } else if (selection.kind === "caret") {
        workspace.setCaret(documentId, surfaceId, selection.position);
      } else {
        workspace.selectRange(documentId, surfaceId, selection.spans);
      }
    },
    revealSelection(): void {
      reveals += 1;
    },
  } as unknown as OveSurfaceHandle;
  const detachAttach = workspace.attachSurface({
    documentId,
    surfaceId,
    dispose: () => undefined,
  });
  const detachRegister = store.registerSurface(surfaceId, handle, panel);
  return {
    surfaceId,
    drawn,
    revealCount: () => reveals,
    detach: () => {
      detachRegister();
      detachAttach();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DocumentStore coordinate and selection actions", () => {
  it("Go To moves the caret and reveals it without changing the document", async () => {
    const document = dnaDocument("doc-goto", "Go To plasmid");
    const { store } = await openStore([descriptor(document, "token-goto")]);
    const surface = mountSurface(store, document.documentId);
    const workspace = workspaceOf(store);
    const before = store.getSnapshot().documents[0];

    expect(store.goToPosition(3)).toBe(true);
    expect(workspace.selection(document.documentId, surface.surfaceId)).toMatchObject({
      caret: 3,
      spans: [],
    });
    expect(store.getSnapshot().selection).toMatchObject({ caret: 3, spans: [] });
    expect(surface.revealCount()).toBe(1);
    expect(store.getSnapshot().documents[0]?.revision).toBe(before?.revision);
    expect(store.getSnapshot().documents[0]?.dirty).toBe(false);
    expect(store.getSnapshot().documents[0]?.canUndo).toBe(false);

    expect(store.goToPosition(9)).toBe(false);
    expect(store.goToPosition(-1)).toBe(false);
    expect(workspace.selection(document.documentId, surface.surfaceId).caret).toBe(3);
    expect(surface.revealCount()).toBe(1);
    surface.detach();
  });

  it("Select Range applies the supported spans and reveals them without a revision", async () => {
    const document = dnaDocument("doc-range", "Select Range plasmid", {
      topology: "circular",
    });
    const { store } = await openStore([descriptor(document, "token-range")]);
    const surface = mountSurface(store, document.documentId);
    const workspace = workspaceOf(store);
    const before = store.getSnapshot().documents[0];

    expect(
      store.selectRangeSpans([
        { kind: "range", start: 6, end: 8 },
        { kind: "range", start: 0, end: 2 },
      ]),
    ).toBe(true);
    expect(workspace.selection(document.documentId, surface.surfaceId)).toMatchObject({
      spans: [
        { kind: "range", start: 6, end: 8 },
        { kind: "range", start: 0, end: 2 },
      ],
      caret: null,
    });
    expect(surface.revealCount()).toBe(1);
    expect(store.getSnapshot().documents[0]?.revision).toBe(before?.revision);
    expect(store.getSnapshot().documents[0]?.dirty).toBe(false);
    expect(store.getSnapshot().documents[0]?.canUndo).toBe(false);
    surface.detach();
  });

  it("Invert Selection selects the complement of the current range spans only", async () => {
    const document = dnaDocument("doc-invert", "Invert plasmid");
    const { store } = await openStore([descriptor(document, "token-invert")]);
    const surface = mountSurface(store, document.documentId);
    const workspace = workspaceOf(store);
    const before = store.getSnapshot().documents[0];

    store.selectSpans([{ kind: "range", start: 2, end: 6 }]);
    const revealedBefore = surface.revealCount();
    expect(store.invertSelection()).toBe(true);
    expect(workspace.selection(document.documentId, surface.surfaceId).spans).toEqual([
      { kind: "range", start: 0, end: 2 },
      { kind: "range", start: 6, end: 8 },
    ]);
    expect(surface.revealCount()).toBe(revealedBefore);
    expect(store.getSnapshot().documents[0]?.revision).toBe(before?.revision);
    expect(store.getSnapshot().documents[0]?.dirty).toBe(false);
    expect(store.getSnapshot().documents[0]?.canUndo).toBe(false);

    expect(store.invertSelection()).toBe(true);
    expect(workspace.selection(document.documentId, surface.surfaceId).spans).toEqual([
      { kind: "range", start: 2, end: 6 },
    ]);

    store.selectSpans([{ kind: "range", start: 0, end: 8 }]);
    expect(store.invertSelection()).toBe(true);
    expect(workspace.selection(document.documentId, surface.surfaceId)).toMatchObject({
      spans: [],
      caret: null,
    });
    expect(store.invertSelection()).toBe(false);
    surface.detach();
  });

  it("Duplicate Feature adds a fresh copy as one command and keeps the original intact", async () => {
    const original: Feature = {
      id: "feat-original",
      name: "GFP",
      type: "CDS",
      strand: "forward",
      location: { kind: "single", segments: [{ start: 1, end: 4 }] },
      color: "#3366cc",
      qualifiers: [{ key: "note", value: "keep" }],
      originNodeId: "history:1",
      metadata: { snapgene: { recentId: "12", other: "kept" } },
    };
    const document = dnaDocument("doc-duplicate", "Duplicate plasmid", {
      features: [original],
    });
    const { store } = await openStore([descriptor(document, "token-duplicate")]);
    const workspace = workspaceOf(store);
    const before = store.getSnapshot().documents[0];

    const result = store.duplicateFeature(original.id);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected duplicate to succeed");
    expect(result.featureId).not.toBe(original.id);

    const after = workspace.document(document.documentId);
    expect(after.features).toHaveLength(2);
    const unchanged = after.features.find((feature) => feature.id === original.id);
    expect(unchanged).toEqual(original);
    const copy = after.features.find((feature) => feature.id === result.featureId);
    expect(copy).toMatchObject({
      id: result.featureId,
      name: original.name,
      type: original.type,
      strand: original.strand,
      location: original.location,
      color: original.color,
      qualifiers: original.qualifiers,
      originNodeId: null,
      metadata: { snapgene: { other: "kept" } },
    });
    expect(copy?.metadata["snapgene"]).not.toHaveProperty("recentId");
    expect(after.revision).toBe((before?.revision ?? 0) + 1);
    expect(store.getSnapshot().documents[0]?.historyEvents).toBe(2);

    expect(store.undo()).toBe(true);
    expect(workspace.document(document.documentId).features).toEqual([original]);
    expect(store.duplicateFeature("missing-feature")).toEqual({
      ok: false,
      code: "missing",
      message: "The selected feature is no longer in the document",
    });
  });
});

describe("DocumentStore safe Close All", () => {
  it("closes all clean documents", async () => {
    const first = dnaDocument("doc-a", "First");
    const second = dnaDocument("doc-b", "Second");
    const { store, doubles } = await openStore([
      descriptor(first, "token-a"),
      descriptor(second, "token-b"),
    ]);

    await expect(store.closeAllDocuments()).resolves.toBe(true);

    expect(store.getSnapshot().documents).toEqual([]);
    expect(doubles.closeDocument).toHaveBeenCalledTimes(2);
    expect(doubles.closeDocument.mock.calls.map((call) => call[0])).toEqual([
      { documentId: "token-a" },
      { documentId: "token-b" },
    ]);
  });

  it("prompts without closing clean tabs, preserves every tab on cancel, then resumes", async () => {
    const clean = dnaDocument("doc-clean", "Clean");
    const dirty = dnaDocument("doc-dirty", "Dirty");
    const { store, doubles } = await openStore([
      descriptor(clean, "token-clean"),
      descriptor(dirty, "token-dirty"),
    ]);
    editDocument(store, "doc-dirty");

    const closing = store.closeAllDocuments();
    await vi.waitFor(() => expect(store.pendingClose()).not.toBeNull());
    expect(store.pendingClose()).toMatchObject({ documentId: "doc-dirty", error: null });
    expect(store.getSnapshot().documents.map((entry) => entry.documentId)).toEqual([
      "doc-clean",
      "doc-dirty",
    ]);
    expect(doubles.closeDocument).not.toHaveBeenCalled();

    store.cancelPendingClose();
    await expect(closing).resolves.toBe(false);
    expect(store.pendingClose()).toBeNull();
    expect(store.getSnapshot().documents.map((entry) => entry.documentId)).toEqual([
      "doc-clean",
      "doc-dirty",
    ]);
    expect(doubles.closeDocument).not.toHaveBeenCalled();

    const retry = store.closeAllDocuments();
    await vi.waitFor(() => expect(store.pendingClose()?.documentId).toBe("doc-dirty"));
    expect(doubles.closeDocument).not.toHaveBeenCalled();
    await store.dontSaveAndClosePending();

    await expect(retry).resolves.toBe(true);
    expect(store.pendingClose()).toBeNull();
    expect(store.getSnapshot().documents).toEqual([]);
    expect(doubles.closeDocument).toHaveBeenCalledTimes(2);
    expect(doubles.closeDocument.mock.calls.map((call) => call[0])).toEqual([
      { documentId: "token-clean" },
      { documentId: "token-dirty" },
    ]);
  });

  it("continues closing clean documents after a dirty document is saved", async () => {
    const dirty = dnaDocument("doc-dirty-first", "Dirty first");
    const clean = dnaDocument("doc-clean-second", "Clean second");
    const { store, doubles } = await openStore([
      descriptor(dirty, "token-dirty-first"),
      descriptor(clean, "token-clean-second"),
    ]);
    editDocument(store, "doc-dirty-first");

    const closing = store.closeAllDocuments();
    await vi.waitFor(() => expect(store.pendingClose()?.documentId).toBe("doc-dirty-first"));
    expect(doubles.closeDocument).not.toHaveBeenCalled();

    await store.saveAndClosePending();

    await expect(closing).resolves.toBe(true);
    expect(store.pendingClose()).toBeNull();
    expect(store.getSnapshot().documents).toEqual([]);
    expect(doubles.saveDocument).toHaveBeenCalledTimes(1);
    expect(doubles.closeDocument.mock.calls.map((call) => call[0])).toEqual([
      { documentId: "token-dirty-first" },
      { documentId: "token-clean-second" },
    ]);
  });

  it("keeps every tab open when the dirty document's save fails", async () => {
    const clean = dnaDocument("doc-clean", "Clean before");
    const dirty = dnaDocument("doc-fail", "Save fails");
    const { store, doubles } = await openStore(
      [descriptor(clean, "token-clean"), descriptor(dirty, "token-fail")],
      {
        saveDocument: vi.fn(async () => ({
          ok: false as const,
          code: "save-failed" as const,
          message: "The document could not be saved",
        })),
      },
    );
    editDocument(store, "doc-fail");

    const closing = store.closeAllDocuments();
    await vi.waitFor(() => expect(store.pendingClose()?.documentId).toBe("doc-fail"));
    await store.saveAndClosePending();

    expect(store.pendingClose()).toMatchObject({
      documentId: "doc-fail",
      error: "The document could not be saved",
    });
    expect(store.getSnapshot().documents.map((entry) => entry.documentId)).toEqual([
      "doc-clean",
      "doc-fail",
    ]);
    expect(doubles.closeDocument).not.toHaveBeenCalled();

    store.cancelPendingClose();
    await expect(closing).resolves.toBe(false);
    expect(store.pendingClose()).toBeNull();
    expect(store.getSnapshot().documents).toHaveLength(2);
    expect(workspaceOf(store).document("doc-fail").residues).toBe("GGACGTACGT");
  });

  it("keeps an earlier saved tab open when a later dirty save fails and Close All is cancelled", async () => {
    const first = dnaDocument("doc-first", "First dirty");
    const second = dnaDocument("doc-second", "Second dirty");
    let saves = 0;
    const { store, doubles } = await openStore(
      [descriptor(first, "token-first"), descriptor(second, "token-second")],
      {
        saveDocument: vi.fn(async (payload: DocumentSavePayload) => {
          saves += 1;
          if (saves === 1) {
            return {
              ok: true as const,
              documentId: payload.documentId,
              formatId: "genbank" as const,
              revision: payload.document.revision,
              savedRevision: payload.document.revision,
              savedHistoryFingerprint: historyFingerprint(payload.history),
              savedAt: TIMESTAMP,
              diagnostics: [],
            };
          }
          return {
            ok: false as const,
            code: "save-failed" as const,
            message: "The later document could not be saved",
          };
        }),
      },
    );
    editDocument(store, "doc-first");
    editDocument(store, "doc-second");

    const closing = store.closeAllDocuments();
    await vi.waitFor(() => expect(store.pendingClose()?.documentId).toBe("doc-first"));
    await store.saveAndClosePending();
    await vi.waitFor(() => expect(store.pendingClose()?.documentId).toBe("doc-second"));
    expect(store.getSnapshot().documents.map((entry) => entry.documentId)).toEqual([
      "doc-first",
      "doc-second",
    ]);
    expect(doubles.closeDocument).not.toHaveBeenCalled();

    await store.saveAndClosePending();
    expect(store.pendingClose()).toMatchObject({
      documentId: "doc-second",
      error: "The later document could not be saved",
    });
    expect(store.getSnapshot().documents.map((entry) => entry.documentId)).toEqual([
      "doc-first",
      "doc-second",
    ]);
    expect(doubles.closeDocument).not.toHaveBeenCalled();

    store.cancelPendingClose();
    await expect(closing).resolves.toBe(false);
    expect(store.pendingClose()).toBeNull();
    expect(store.getSnapshot().documents.map((entry) => entry.documentId)).toEqual([
      "doc-first",
      "doc-second",
    ]);
    expect(
      store.getSnapshot().documents.find((entry) => entry.documentId === "doc-first")?.dirty,
    ).toBe(false);
    expect(
      store.getSnapshot().documents.find((entry) => entry.documentId === "doc-second")?.dirty,
    ).toBe(true);
    expect(doubles.closeDocument).not.toHaveBeenCalled();
  });
});
