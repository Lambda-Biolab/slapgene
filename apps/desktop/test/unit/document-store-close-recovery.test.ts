import { readFileSync } from "node:fs";
import {
  appendSnapshotEvent,
  createRootHistory,
  moleculeDocumentFromDraft,
  type HistoryGraph,
  type MoleculeDocument,
  type StableId,
  type Timestamp,
} from "@slapgene/core";
import { parseSnapGeneDna } from "@slapgene/formats";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CloseDocumentDialog } from "../../src/renderer/src/components/CloseDocumentDialog";
import { ViewPanel } from "../../src/renderer/src/components/ViewPanel";
import { WindowCloseDialog } from "../../src/renderer/src/components/WindowCloseDialog";
import { DocumentStore, type PendingCloseDocument } from "../../src/renderer/src/document-store";
import {
  emptyHistoryDisplayState,
  hideSelectedOperationPlusAncestors,
} from "../../src/renderer/src/history-display-state";
import { historyFingerprint } from "../../src/shared/history-fingerprint";
import type {
  DocumentAutosaveResponse,
  DocumentAutosaveSuccess,
  DocumentFormatId,
  DocumentOpenSuccess,
  DocumentSavePayload,
  DocumentSaveSuccess,
  SlapGeneBridge,
  OperationResponse,
  RecoveryEntry,
} from "../../src/shared/ipc";

/**
 * Renderer close prompts, automatic recovery journals and startup recovery
 * actions over the real core authority and adapter workspace. The bridge is a
 * stub at the IPC boundary: these tests prove what the renderer sends, when it
 * sends it, and what state remains untouched on refusal.
 */

const DOCUMENT_ID = "doc-close-recovery";
const TOKEN = "token-close-recovery";
const TIMESTAMP = "2026-02-03T04:05:06.000Z";
const NOW = TIMESTAMP as Timestamp;
const RESIDUES = "ACGTACGTACGT";
const HISTORY_WARNING = {
  code: "codec.dna.history-not-imported",
  path: "$.history",
  severity: "warning" as const,
  message:
    "The file contains 1 SnapGene History packet; the flat .dna load path retains them as opaque metadata but does not import a History graph",
};
const NATIVE_HISTORY_LIMITATION = {
  code: "codec.history.native-revision-derived",
  path: "$.history.tree",
  severity: "warning" as const,
  message:
    "Native history records no document revision; ancestor state revisions were derived from tree depth",
};
const NATIVE_HISTORY_REFUSAL = {
  code: "codec.history.native-unsupported",
  path: "$.metadata.snapgene.blockOrder",
  severity: "error" as const,
  message:
    "0x0B history packets are present without a 0x07 history tree; the single-packet OpenGene XZ/XML dialect is not native SnapGene History",
};

function historyClock(author = "SlapGene"): {
  readonly now: () => Timestamp;
  readonly nextId: (prefix: string) => StableId;
  readonly author: string;
} {
  let counter = 0;
  return {
    now: () => NOW,
    nextId: (prefix: string): StableId => {
      counter += 1;
      return `${prefix}:${String(counter)}`;
    },
    author,
  };
}

function baseDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: DOCUMENT_ID,
    name: "Close recovery plasmid",
    molecule: "dna",
    topology: "circular",
    residues: RESIDUES,
  });
}

function descriptor(
  formatId: DocumentFormatId,
  document: MoleculeDocument,
  history: HistoryGraph | null,
  savedRevision: number | null,
  savedHistoryFingerprint: string | null,
  diagnostics: DocumentOpenSuccess["diagnostics"] = [],
): DocumentOpenSuccess {
  return {
    ok: true,
    documentId: TOKEN,
    formatId,
    document,
    history,
    savedRevision,
    savedHistoryFingerprint,
    recovered: false,
    diagnostics,
  };
}

function recoveryEntry(
  recoveryId: string,
  action: RecoveryEntry["action"],
  reason: RecoveryEntry["reason"],
): RecoveryEntry {
  return {
    recoveryId,
    documentName: "Close recovery plasmid",
    formatId: "genbank",
    journalRevision: 1,
    savedRevision: 0,
    createdAt: TIMESTAMP,
    action,
    reason,
  };
}

interface BridgeDoubles {
  readonly inspectRecords: ReturnType<typeof vi.fn>;
  readonly autosaveDocument: ReturnType<typeof vi.fn>;
  readonly saveDocument: ReturnType<typeof vi.fn>;
  readonly saveDocumentAs: ReturnType<typeof vi.fn>;
  readonly closeDocument: ReturnType<typeof vi.fn>;
  readonly listRecoveryEntries: ReturnType<typeof vi.fn>;
  readonly restoreRecoveryEntry: ReturnType<typeof vi.fn>;
  readonly discardRecoveryEntry: ReturnType<typeof vi.fn>;
}

function makeBridge(
  opened: DocumentOpenSuccess | null,
  overrides: Partial<BridgeDoubles> = {},
): BridgeDoubles {
  const doubles: BridgeDoubles = {
    inspectRecords: vi.fn(async () => opened),
    autosaveDocument: vi.fn(async (payload: DocumentSavePayload) => ({
      ok: true as const,
      documentId: payload.documentId,
      journaled: true,
      revision: payload.document.revision,
      baseRevision: 0,
      reason: "journal-written" as const,
    })),
    saveDocument: vi.fn(async (payload: DocumentSavePayload) => {
      const success: DocumentSaveSuccess = {
        ok: true,
        documentId: payload.documentId,
        formatId: "genbank",
        revision: payload.document.revision,
        savedRevision: payload.document.revision,
        savedHistoryFingerprint: historyFingerprint(payload.history),
        savedAt: TIMESTAMP,
        diagnostics: [],
      };
      return success;
    }),
    saveDocumentAs: vi.fn(async (payload: DocumentSavePayload) => {
      const success: DocumentSaveSuccess = {
        ok: true,
        documentId: payload.documentId,
        formatId: "opengene-project",
        revision: payload.document.revision,
        savedRevision: payload.document.revision,
        savedHistoryFingerprint: historyFingerprint(payload.history),
        savedAt: TIMESTAMP,
        diagnostics: [],
      };
      return success;
    }),
    closeDocument: vi.fn(async () => ({ ok: true as const })),
    listRecoveryEntries: vi.fn(async () => ({ ok: true as const, entries: [] })),
    restoreRecoveryEntry: vi.fn(async () => ({
      ok: false as const,
      code: "unknown-recovery" as const,
      message: "Unknown recovery entry",
    })),
    discardRecoveryEntry: vi.fn(async () => ({ ok: true as const })),
    ...overrides,
  };
  return doubles;
}

function installWindow(doubles: BridgeDoubles): void {
  vi.stubGlobal("window", {
    slapgene: doubles as unknown as SlapGeneBridge,
    setTimeout: (handler: () => void, timeout?: number) => setTimeout(handler, timeout),
    clearTimeout: (id: number) => {
      clearTimeout(id);
    },
  });
}

function workspaceOf(store: DocumentStore) {
  const workspace = store.currentWorkspace();
  if (workspace === null) throw new Error("workspace was not built");
  return workspace;
}

function summaryOf(store: DocumentStore) {
  return store.getSnapshot().documents.find((entry) => entry.documentId === DOCUMENT_ID);
}

const noop = (): void => undefined;

function renderHistoryView(store: DocumentStore): string {
  const snapshot = store.getSnapshot();
  const workspace = workspaceOf(store);
  return renderToStaticMarkup(
    createElement(ViewPanel, {
      activeView: "history",
      workspace,
      generation: snapshot.generation,
      documents: snapshot.documents,
      mounts: [],
      activeDocumentId: DOCUMENT_ID,
      activeDocumentModel: workspace.document(DOCUMENT_ID),
      history: workspace.history(DOCUMENT_ID),
      enzymeNames: [],
      selectionSpans: [],
      onSeekOverview: noop,
      selectedEntity: null,
      onSelectEntity: noop,
      onInspectEntity: noop,
      onShowEntity: noop,
      onEditEntity: noop,
      onRemoveFeature: noop,
      onAddFeature: noop,
      onEditFeature: noop,
      onColorFeature: noop,
      onRemovePrimer: noop,
      onEditPrimer: noop,
    }),
  );
}

function insertAtStart(store: DocumentStore, residues: string): void {
  const result = workspaceOf(store).submitOperation(DOCUMENT_ID, `${DOCUMENT_ID}::sequence`, {
    kind: "insert",
    at: { kind: "caret", start: 0, end: 0 },
    residues,
  });
  expect(result.status).toBe("accepted");
  store.refresh(true);
}

async function openStore(doubles: BridgeDoubles): Promise<DocumentStore> {
  installWindow(doubles);
  const store = new DocumentStore();
  await store.openDocument();
  return store;
}

async function openEditedSavedStore(
  overrides: Partial<BridgeDoubles> = {},
): Promise<{ readonly store: DocumentStore; readonly doubles: BridgeDoubles }> {
  const document = baseDocument();
  const opened = descriptor("genbank", document, null, 0, null);
  const doubles = makeBridge(opened, overrides);
  const store = await openStore(doubles);
  insertAtStart(store, "GG");
  return { store, doubles };
}

const SECOND_DOCUMENT_ID = "doc-close-recovery-second";
const SECOND_TOKEN = "token-close-recovery-second";

type RecoveryClosePath = "tab" | "window";

function autosaveSuccess(
  overrides: Partial<DocumentAutosaveSuccess> = {},
): DocumentAutosaveSuccess {
  return {
    ok: true,
    documentId: TOKEN,
    journaled: true,
    revision: 1,
    baseRevision: 0,
    reason: "journal-written",
    ...overrides,
  };
}

async function attemptRecoveryClose(
  path: RecoveryClosePath,
  autosave: () => Promise<DocumentAutosaveResponse>,
): Promise<{
  readonly store: DocumentStore;
  readonly doubles: BridgeDoubles;
  readonly ok: boolean;
  readonly message: string | null;
}> {
  const { store, doubles } = await openEditedSavedStore({
    autosaveDocument: vi.fn(autosave),
  });
  if (path === "tab") {
    await store.closeDocument(DOCUMENT_ID);
    await store.closeWithRecoveryPending();
    const pending = store.pendingClose();
    return {
      store,
      doubles,
      ok: pending === null,
      message: pending?.error ?? null,
    };
  }
  const outcome = await store.closeWithRecoveryForWindow();
  return {
    store,
    doubles,
    ok: outcome.ok,
    message: outcome.ok ? null : outcome.message,
  };
}

function expectRecoveryJournalFailureRetainsDirtyDocument(
  path: RecoveryClosePath,
  result: Awaited<ReturnType<typeof attemptRecoveryClose>>,
  message: string,
): void {
  expect(result.ok).toBe(false);
  expect(result.message).toBe(message);
  expect(result.doubles.autosaveDocument).toHaveBeenCalledTimes(1);
  expect(result.doubles.closeDocument).not.toHaveBeenCalled();
  expect(result.doubles.saveDocument).not.toHaveBeenCalled();
  expect(summaryOf(result.store)).toMatchObject({
    documentId: DOCUMENT_ID,
    revision: 1,
    savedRevision: 0,
    dirty: true,
  });
  expect(workspaceOf(result.store).document(DOCUMENT_ID).residues).toBe(`GG${RESIDUES}`);
  if (path === "tab") {
    expect(result.store.pendingClose()).toMatchObject({
      documentId: DOCUMENT_ID,
      busy: false,
      error: message,
    });
  }
}

function editDocument(store: DocumentStore, documentId: string, residues = "GG"): void {
  const result = workspaceOf(store).submitOperation(documentId, `${documentId}::sequence`, {
    kind: "insert",
    at: { kind: "caret", start: 0, end: 0 },
    residues,
  });
  expect(result.status).toBe("accepted");
  store.refresh(true);
}

async function openTwoDirtySavedDocs(overrides: Partial<BridgeDoubles> = {}): Promise<{
  readonly store: DocumentStore;
  readonly doubles: BridgeDoubles;
  readonly first: MoleculeDocument;
  readonly second: MoleculeDocument;
}> {
  const first = baseDocument();
  const second: MoleculeDocument = {
    ...baseDocument(),
    documentId: SECOND_DOCUMENT_ID,
    name: "Second close recovery plasmid",
  };
  const firstOpened = descriptor("genbank", first, null, 0, null);
  const secondOpened: DocumentOpenSuccess = {
    ...descriptor("genbank", second, null, 0, null),
    documentId: SECOND_TOKEN,
  };
  let opens = 0;
  const inspectRecords = vi.fn(async () => (opens++ === 0 ? firstOpened : secondOpened));
  const doubles = makeBridge(null, { inspectRecords, ...overrides });
  const store = await openStore(doubles);
  await store.openDocument();
  editDocument(store, DOCUMENT_ID);
  editDocument(store, SECOND_DOCUMENT_ID);
  return { store, doubles, first, second };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

const AUTOSAVE_WAIT_MS = 1_000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("DocumentStore automatic recovery journals", () => {
  it("debounces dirty edits, coalesces bursts and never repeats an unchanged journal", async () => {
    const { store, doubles } = await openEditedSavedStore();
    installWindow(doubles);
    expect(doubles.autosaveDocument).not.toHaveBeenCalled();

    // The first edit was already scheduled by openEditedSavedStore; a second
    // edit inside the debounce window must replace it and journal only once.
    insertAtStart(store, "TT");
    await vi.advanceTimersByTimeAsync(399);
    expect(doubles.autosaveDocument).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2);

    expect(doubles.autosaveDocument).toHaveBeenCalledTimes(1);
    const payload = doubles.autosaveDocument.mock.calls[0]?.[0] as DocumentSavePayload;
    expect(payload.documentId).toBe(TOKEN);
    expect(payload.document.revision).toBe(2);
    expect(payload.document.residues).toBe(`TTGG${RESIDUES}`);
    expect(payload.history).toEqual(workspaceOf(store).history(DOCUMENT_ID));
    expect(doubles.saveDocument).not.toHaveBeenCalled();

    // A journal write is not a save: the document stays dirty and its saved
    // revision remains the last durable project savepoint.
    const afterJournal = summaryOf(store);
    expect(afterJournal).toMatchObject({ revision: 2, savedRevision: 0, dirty: true });

    // Selection, view and render refreshes revisit the same document state.
    for (let pass = 0; pass < 5; pass += 1) {
      store.refresh(true);
      store.setActivePanel(pass % 2 === 0 ? "sequence" : "map");
    }
    await vi.advanceTimersByTimeAsync(AUTOSAVE_WAIT_MS);
    expect(doubles.autosaveDocument).toHaveBeenCalledTimes(1);

    // A real edit changes the signature and journals once more.
    insertAtStart(store, "A");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_WAIT_MS);
    expect(doubles.autosaveDocument).toHaveBeenCalledTimes(2);
    const nextPayload = doubles.autosaveDocument.mock.calls[1]?.[0] as DocumentSavePayload;
    expect(nextPayload.document.revision).toBe(3);
    expect(summaryOf(store)).toMatchObject({ revision: 3, savedRevision: 0, dirty: true });
  });

  it("journals a same-revision History-only project change and keeps the saved baseline", async () => {
    const document = baseDocument();
    const savedHistory = createRootHistory(document, historyClock());
    const opened = descriptor(
      "opengene-project",
      document,
      savedHistory,
      0,
      historyFingerprint(savedHistory),
    );
    const doubles = makeBridge(opened);
    const store = await openStore(doubles);
    expect(summaryOf(store)).toMatchObject({
      revision: 0,
      savedRevision: 0,
      historyEvents: savedHistory.events.length,
      dirty: false,
    });

    expect(store.eraseHistory()).toEqual({ ok: true, history: null });
    expect(summaryOf(store)).toMatchObject({
      revision: 0,
      savedRevision: 0,
      historyEvents: null,
      dirty: true,
    });

    await vi.advanceTimersByTimeAsync(AUTOSAVE_WAIT_MS);
    expect(doubles.autosaveDocument).toHaveBeenCalledTimes(1);
    const payload = doubles.autosaveDocument.mock.calls[0]?.[0] as DocumentSavePayload;
    expect(payload.document.revision).toBe(0);
    expect(payload.history).toBeNull();
    expect(doubles.saveDocument).not.toHaveBeenCalled();
    expect(summaryOf(store)).toMatchObject({ revision: 0, savedRevision: 0, dirty: true });
  });

  it("keeps display-only hiding of a native History graph out of dirty state and automatic journals", async () => {
    const document = baseDocument();
    const history = createRootHistory(document, historyClock());
    const opened = descriptor("snapgene-dna", document, history, 0, historyFingerprint(history), [
      NATIVE_HISTORY_LIMITATION,
    ]);
    const doubles = makeBridge(opened);
    const store = await openStore(doubles);
    const scope = { documentId: DOCUMENT_ID, paneId: "primary" };
    const hidden = hideSelectedOperationPlusAncestors(
      emptyHistoryDisplayState(),
      history,
      scope,
      history.events[0]?.id ?? "",
    );
    expect(hidden).not.toEqual(emptyHistoryDisplayState());

    store.setHistoryDisplayState(hidden);
    store.refresh(true);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_WAIT_MS);

    expect(store.historyDisplayState()).toBe(hidden);
    expect(summaryOf(store)).toMatchObject({
      revision: 0,
      savedRevision: 0,
      dirty: false,
      historyEvents: history.events.length,
    });
    expect(workspaceOf(store).history(DOCUMENT_ID)).toEqual(history);
    expect(workspaceOf(store).document(DOCUMENT_ID)).toEqual(document);
    expect(doubles.autosaveDocument).not.toHaveBeenCalled();
    expect(doubles.saveDocument).not.toHaveBeenCalled();
  });

  it("does not autosave a clean or pathless document", async () => {
    const cleanDocument = baseDocument();
    const clean = makeBridge(descriptor("genbank", cleanDocument, null, 0, null));
    const cleanStore = await openStore(clean);
    cleanStore.refresh(true);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_WAIT_MS);
    expect(clean.autosaveDocument).not.toHaveBeenCalled();

    const pathlessDocument = baseDocument();
    const pathless = makeBridge(descriptor("plain-text", pathlessDocument, null, null, null));
    const pathlessStore = await openStore(pathless);
    expect(summaryOf(pathlessStore)?.dirty).toBe(true);
    pathlessStore.refresh(true);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_WAIT_MS);
    expect(pathless.autosaveDocument).not.toHaveBeenCalled();
  });

  it("clears pending autosave timers when the window is cleared to close", async () => {
    const { store, doubles } = await openEditedSavedStore();
    installWindow(doubles);
    store.clearAutosaveForWindowClose();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_WAIT_MS);
    expect(doubles.autosaveDocument).not.toHaveBeenCalled();
  });
});

describe("Close dialog actions", () => {
  it("offers explicit non-default Don't Save and omits impossible recovery for a pathless tab", () => {
    const markup = renderToStaticMarkup(
      createElement(CloseDocumentDialog, {
        documentName: "Pathless document",
        busy: false,
        error: null,
        canCloseWithRecovery: false,
        onSave: noop,
        onDontSave: noop,
        onCloseWithRecovery: noop,
        onCancel: noop,
      }),
    );
    expect(markup).toContain('class="primary-button" data-testid="close-document-dialog-save"');
    expect(markup).toContain(
      'class="secondary-button" data-testid="close-document-dialog-dont-save"',
    );
    expect(markup).toMatch(
      /data-testid="close-document-dialog-dont-save">Don(?:&#x27;|')t Save<\/button>/,
    );
    expect(markup).not.toContain("close-document-dialog-recovery");
    expect(markup).toContain("no saved file location");
    expect(markup).toContain("Save them, close without saving, or keep the document open.");
  });

  it("keeps Close with Recovery available beside Don't Save for a saved dirty tab", () => {
    const markup = renderToStaticMarkup(
      createElement(CloseDocumentDialog, {
        documentName: "Saved dirty document",
        busy: false,
        error: null,
        canCloseWithRecovery: true,
        onSave: noop,
        onDontSave: noop,
        onCloseWithRecovery: noop,
        onCancel: noop,
      }),
    );
    expect(markup).toContain("close-document-dialog-dont-save");
    expect(markup).toContain("close-document-dialog-recovery");
    expect(markup).toContain("Close with Recovery writes a recovery journal");
    expect(markup).not.toContain("no saved file location");
  });

  it("offers explicit non-default Don't Save in the window close dialog and hides impossible recovery", () => {
    const pathless = renderToStaticMarkup(
      createElement(WindowCloseDialog, {
        dirtyCount: 1,
        busy: false,
        error: null,
        recoveryAvailable: false,
        recoveryUnavailableReason:
          "Close with Recovery is unavailable because a dirty document has no saved file location yet. Save it first or close without saving.",
        onSaveAll: noop,
        onDontSave: noop,
        onCloseWithRecovery: noop,
        onCancel: noop,
      }),
    );
    expect(pathless).toContain('class="primary-button" data-testid="window-close-dialog-save-all"');
    expect(pathless).toContain(
      'class="secondary-button" data-testid="window-close-dialog-dont-save"',
    );
    expect(pathless).toMatch(
      /data-testid="window-close-dialog-dont-save">Don(?:&#x27;|')t Save<\/button>/,
    );
    expect(pathless).not.toContain("window-close-dialog-recovery");
    expect(pathless).toContain("no saved file location");

    const available = renderToStaticMarkup(
      createElement(WindowCloseDialog, {
        dirtyCount: 1,
        busy: false,
        error: null,
        recoveryAvailable: true,
        recoveryUnavailableReason: null,
        onSaveAll: noop,
        onDontSave: noop,
        onCloseWithRecovery: noop,
        onCancel: noop,
      }),
    );
    expect(available).toContain("window-close-dialog-dont-save");
    expect(available).toContain("window-close-dialog-recovery");
    expect(available).toContain("Close with Recovery writes a recovery journal");
  });
});

describe("DocumentStore close prompts", () => {
  it("closes a clean document directly without a prompt", async () => {
    const document = baseDocument();
    const doubles = makeBridge(descriptor("genbank", document, null, 0, null));
    const store = await openStore(doubles);

    await store.closeDocument(DOCUMENT_ID);

    expect(doubles.closeDocument).toHaveBeenCalledWith({ documentId: TOKEN });
    expect(store.pendingClose()).toBeNull();
    expect(store.getSnapshot().documents).toEqual([]);
  });

  it("closes a clean opened .dna fixture copy without a prompt", async () => {
    const fixture = new URL(
      "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
      import.meta.url,
    );
    const parsed = parseSnapGeneDna(new Uint8Array(readFileSync(fixture)), {
      documentId: DOCUMENT_ID,
      revision: 0,
      name: "annotated_preservation.dna",
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const doubles = makeBridge(
      descriptor(
        "snapgene-dna",
        parsed.value,
        null,
        parsed.value.revision,
        null,
        parsed.diagnostics,
      ),
    );
    const store = await openStore(doubles);
    expect(summaryOf(store)?.dirty).toBe(false);

    await store.closeDocument(DOCUMENT_ID);

    expect(doubles.closeDocument).toHaveBeenCalledWith({ documentId: TOKEN });
    expect(store.pendingClose()).toBeNull();
    expect(store.getSnapshot().documents).toEqual([]);
  });

  it("prompts for a dirty document and Cancel leaves the tab and bytes untouched", async () => {
    const { store, doubles } = await openEditedSavedStore();
    await store.closeDocument(DOCUMENT_ID);

    expect(doubles.closeDocument).not.toHaveBeenCalled();
    const request: PendingCloseDocument | null = store.pendingClose();
    expect(request).toMatchObject({
      documentId: DOCUMENT_ID,
      documentName: "Close recovery plasmid",
      busy: false,
      error: null,
      canCloseWithRecovery: true,
    });
    expect(summaryOf(store)?.dirty).toBe(true);
    expect(workspaceOf(store).document(DOCUMENT_ID).residues).toBe(`GG${RESIDUES}`);

    store.cancelPendingClose();
    expect(store.pendingClose()).toBeNull();
    expect(doubles.closeDocument).not.toHaveBeenCalled();
    expect(summaryOf(store)?.documentId).toBe(DOCUMENT_ID);
    expect(workspaceOf(store).document(DOCUMENT_ID).residues).toBe(`GG${RESIDUES}`);
  });

  it("Save closes a dirty tab only after the durable save succeeds", async () => {
    const pendingSave = deferred<DocumentSaveSuccess>();
    const { store, doubles } = await openEditedSavedStore({
      saveDocument: vi.fn(() => pendingSave.promise),
    });
    await store.closeDocument(DOCUMENT_ID);
    const action = store.saveAndClosePending();

    await Promise.resolve();
    expect(doubles.saveDocument).toHaveBeenCalledTimes(1);
    const payload = doubles.saveDocument.mock.calls[0]?.[0] as DocumentSavePayload;
    expect(payload.documentId).toBe(TOKEN);
    expect(payload.document.revision).toBe(1);
    expect(doubles.closeDocument).not.toHaveBeenCalled();
    expect(store.pendingClose()).toMatchObject({ busy: true, error: null });
    expect(summaryOf(store)?.documentId).toBe(DOCUMENT_ID);

    pendingSave.resolve({
      ok: true,
      documentId: TOKEN,
      formatId: "genbank",
      revision: 1,
      savedRevision: 1,
      savedHistoryFingerprint: null,
      savedAt: TIMESTAMP,
      diagnostics: [],
    });
    await action;

    expect(doubles.closeDocument).toHaveBeenCalledTimes(1);
    expect(doubles.autosaveDocument).not.toHaveBeenCalled();
    expect(store.pendingClose()).toBeNull();
    expect(store.getSnapshot().documents).toEqual([]);
  });

  it("keeps a dirty tab open when a live edit arrives while its save is in flight", async () => {
    const pendingSave = deferred<DocumentSaveSuccess>();
    const { store, doubles } = await openEditedSavedStore({
      saveDocument: vi.fn(() => pendingSave.promise),
    });
    await store.closeDocument(DOCUMENT_ID);
    const action = store.saveAndClosePending();
    await Promise.resolve();
    expect(doubles.saveDocument).toHaveBeenCalledTimes(1);

    insertAtStart(store, "TT");
    pendingSave.resolve({
      ok: true,
      documentId: TOKEN,
      formatId: "genbank",
      revision: 1,
      savedRevision: 1,
      savedHistoryFingerprint: null,
      savedAt: TIMESTAMP,
      diagnostics: [],
    });
    await action;

    expect(doubles.closeDocument).not.toHaveBeenCalled();
    expect(store.pendingClose()).toMatchObject({ documentId: DOCUMENT_ID, busy: false });
    expect(store.pendingClose()?.error).toContain("changed while it was being saved");
    expect(summaryOf(store)?.dirty).toBe(true);
    expect(workspaceOf(store).document(DOCUMENT_ID).revision).toBe(2);
  });

  it("keeps a dirty tab open with the refusal when Save fails", async () => {
    const { store, doubles } = await openEditedSavedStore({
      saveDocument: vi.fn(async () => ({
        ok: false as const,
        code: "save-failed" as const,
        message: "The save target changed on disk",
      })),
    });
    await store.closeDocument(DOCUMENT_ID);
    await store.saveAndClosePending();

    expect(doubles.closeDocument).not.toHaveBeenCalled();
    expect(store.pendingClose()).toMatchObject({
      documentId: DOCUMENT_ID,
      busy: false,
      error: "The save target changed on disk",
    });
    expect(summaryOf(store)?.dirty).toBe(true);
    expect(workspaceOf(store).document(DOCUMENT_ID).residues).toBe(`GG${RESIDUES}`);
  });

  it("Close with Recovery journals the current document plus History then closes", async () => {
    const document = baseDocument();
    const history = createRootHistory(document, historyClock());
    const opened = descriptor(
      "opengene-project",
      document,
      history,
      0,
      historyFingerprint(history),
    );
    const autosave = vi.fn(async (payload: DocumentSavePayload) => ({
      ok: true as const,
      documentId: payload.documentId,
      journaled: true,
      revision: payload.document.revision,
      baseRevision: 0,
      reason: "journal-written" as const,
    }));
    const doubles = makeBridge(opened, { autosaveDocument: autosave });
    const store = await openStore(doubles);
    insertAtStart(store, "GG");
    expect(store.eraseHistory()).toEqual({ ok: true, history: null });
    await store.closeDocument(DOCUMENT_ID);

    await store.closeWithRecoveryPending();

    expect(autosave).toHaveBeenCalledTimes(1);
    const payload = autosave.mock.calls[0]?.[0] as DocumentSavePayload;
    expect(payload.documentId).toBe(TOKEN);
    expect(payload.document.revision).toBe(1);
    expect(payload.document.residues).toBe(`GG${RESIDUES}`);
    expect(payload.history).toBeNull();
    expect(doubles.saveDocument).not.toHaveBeenCalled();
    expect(doubles.closeDocument).toHaveBeenCalledTimes(1);
    expect(store.pendingClose()).toBeNull();
    expect(store.getSnapshot().documents).toEqual([]);
  });

  it("journals only the trimmed History after Close with Recovery", async () => {
    const marker = "REMOVED_PRE_TRIM_DOCUMENT_NAME_3b6d";
    const removedRootDocument: MoleculeDocument = {
      ...baseDocument(),
      name: marker,
    };
    const currentDocument: MoleculeDocument = {
      ...baseDocument(),
      revision: 1,
      name: "Trimmed close recovery plasmid",
    };
    const clock = historyClock();
    const root = createRootHistory(removedRootDocument, clock);
    const history = appendSnapshotEvent(root, {
      inputDocument: removedRootDocument,
      outputDocument: currentDocument,
      label: "Edit",
      parameters: {},
      operation: {
        kind: "set-methylation",
        flags: { dam: true, dcm: false, ecoki: false },
      },
      clock,
    });
    const rootEventId = root.events[0]?.id ?? "";
    const rootStateId = root.states[0]?.stateId ?? "";
    const opened = descriptor(
      "opengene-project",
      currentDocument,
      history,
      currentDocument.revision,
      historyFingerprint(history),
    );
    const doubles = makeBridge(opened, {
      autosaveDocument: vi.fn(async (payload: DocumentSavePayload) => ({
        ok: true as const,
        documentId: payload.documentId,
        journaled: true,
        revision: payload.document.revision,
        baseRevision: currentDocument.revision,
        reason: "journal-written" as const,
      })),
    });
    const store = await openStore(doubles);
    expect(summaryOf(store)).toMatchObject({ revision: 1, savedRevision: 1, dirty: false });

    const trimmed = store.trimHistoryByDepth(0);
    expect(trimmed.ok).toBe(true);
    if (!trimmed.ok) return;
    expect(trimmed.history).not.toBeNull();
    if (trimmed.history === null) return;
    expect(trimmed.history.events.some((event) => event.id === rootEventId)).toBe(false);
    expect(trimmed.history.states.some((state) => state.stateId === rootStateId)).toBe(false);
    expect(JSON.stringify(trimmed.history)).not.toContain(marker);
    expect(summaryOf(store)).toMatchObject({ revision: 1, savedRevision: 1, dirty: true });

    await store.closeDocument(DOCUMENT_ID);
    expect(doubles.saveDocument).not.toHaveBeenCalled();
    await store.closeWithRecoveryPending();

    expect(doubles.autosaveDocument).toHaveBeenCalledTimes(1);
    const payload = doubles.autosaveDocument.mock.calls[0]?.[0] as DocumentSavePayload;
    expect(payload.documentId).toBe(TOKEN);
    expect(payload.document).toEqual(currentDocument);
    expect(payload.history).toEqual(trimmed.history);
    expect(JSON.stringify(payload.history)).not.toContain(marker);
    expect(doubles.closeDocument).toHaveBeenCalledTimes(1);
    expect(store.pendingClose()).toBeNull();
  });

  it("keeps a dirty tab open when a live edit arrives while its recovery journal is written", async () => {
    const pendingAutosave = deferred<DocumentAutosaveSuccess>();
    const { store, doubles } = await openEditedSavedStore({
      autosaveDocument: vi.fn(() => pendingAutosave.promise),
    });
    await store.closeDocument(DOCUMENT_ID);
    const action = store.closeWithRecoveryPending();
    await Promise.resolve();
    expect(doubles.autosaveDocument).toHaveBeenCalledTimes(1);

    insertAtStart(store, "TT");
    pendingAutosave.resolve({
      ok: true,
      documentId: TOKEN,
      journaled: true,
      revision: 1,
      baseRevision: 0,
      reason: "journal-written",
    });
    await action;

    expect(doubles.closeDocument).not.toHaveBeenCalled();
    expect(store.pendingClose()).toMatchObject({ documentId: DOCUMENT_ID, busy: false });
    expect(store.pendingClose()?.error).toContain("changed while its recovery journal");
    expect(summaryOf(store)?.dirty).toBe(true);
    expect(workspaceOf(store).document(DOCUMENT_ID).revision).toBe(2);
  });

  it("keeps a pathless dirty document open with an explanation instead of journaling", async () => {
    const document = baseDocument();
    const pathless = makeBridge(descriptor("plain-text", document, null, null, null));
    const store = await openStore(pathless);
    insertAtStart(store, "GG");
    await store.closeDocument(DOCUMENT_ID);
    expect(store.pendingClose()).toMatchObject({ canCloseWithRecovery: false });

    await store.closeWithRecoveryPending();

    expect(pathless.autosaveDocument).not.toHaveBeenCalled();
    expect(pathless.closeDocument).not.toHaveBeenCalled();
    const request = store.pendingClose();
    expect(request).toMatchObject({ documentId: DOCUMENT_ID, busy: false });
    expect(request?.error).toContain("no saved file location");
    expect(summaryOf(store)?.documentId).toBe(DOCUMENT_ID);
    expect(workspaceOf(store).document(DOCUMENT_ID).residues).toBe(`GG${RESIDUES}`);
  });

  it("closes a dirty pathless tab without saving or journaling when Don't Save is chosen", async () => {
    const document = baseDocument();
    const pathless = makeBridge(descriptor("plain-text", document, null, null, null));
    const store = await openStore(pathless);
    insertAtStart(store, "GG");
    await store.closeDocument(DOCUMENT_ID);
    expect(store.pendingClose()).toMatchObject({
      documentId: DOCUMENT_ID,
      canCloseWithRecovery: false,
    });

    await store.dontSaveAndClosePending();

    expect(pathless.saveDocument).not.toHaveBeenCalled();
    expect(pathless.saveDocumentAs).not.toHaveBeenCalled();
    expect(pathless.autosaveDocument).not.toHaveBeenCalled();
    expect(pathless.closeDocument).toHaveBeenCalledWith({ documentId: TOKEN });
    expect(store.pendingClose()).toBeNull();
    expect(store.getSnapshot().documents).toEqual([]);
  });

  it("closes a dirty saved tab without saving or journaling when Don't Save is chosen", async () => {
    const { store, doubles } = await openEditedSavedStore();
    await store.closeDocument(DOCUMENT_ID);

    await store.dontSaveAndClosePending();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_WAIT_MS);

    expect(doubles.saveDocument).not.toHaveBeenCalled();
    expect(doubles.saveDocumentAs).not.toHaveBeenCalled();
    expect(doubles.autosaveDocument).not.toHaveBeenCalled();
    expect(doubles.closeDocument).toHaveBeenCalledWith({ documentId: TOKEN });
    expect(store.pendingClose()).toBeNull();
    expect(store.getSnapshot().documents).toEqual([]);
  });

  it("keeps a stale or refused target open with the explanation", async () => {
    const { store, doubles } = await openEditedSavedStore({
      autosaveDocument: vi.fn(async () => ({
        ok: false as const,
        code: "autosave-failed" as const,
        message: "The saved target changed before the recovery journal could be written",
      })),
    });
    await store.closeDocument(DOCUMENT_ID);

    await store.closeWithRecoveryPending();

    expect(doubles.autosaveDocument).toHaveBeenCalledTimes(1);
    expect(doubles.closeDocument).not.toHaveBeenCalled();
    expect(store.pendingClose()).toMatchObject({
      documentId: DOCUMENT_ID,
      busy: false,
      error: "The saved target changed before the recovery journal could be written",
    });
    expect(summaryOf(store)?.documentId).toBe(DOCUMENT_ID);
    expect(workspaceOf(store).document(DOCUMENT_ID).residues).toBe(`GG${RESIDUES}`);
  });

  it("does not close when the service reports no journal was written", async () => {
    const { store, doubles } = await openEditedSavedStore({
      autosaveDocument: vi.fn(async (payload: DocumentSavePayload) => ({
        ok: true as const,
        documentId: payload.documentId,
        journaled: false,
        revision: payload.document.revision,
        baseRevision: 0,
        reason: "no-changes" as const,
      })),
    });
    await store.closeDocument(DOCUMENT_ID);

    await store.closeWithRecoveryPending();

    expect(doubles.closeDocument).not.toHaveBeenCalled();
    const request = store.pendingClose();
    expect(request).toMatchObject({ documentId: DOCUMENT_ID, busy: false });
    expect(request?.error).toBeTruthy();
    expect(summaryOf(store)?.documentId).toBe(DOCUMENT_ID);
  });
});

describe("DocumentStore whole-window close decisions", () => {
  it("reports clean windows as having no dirty documents", async () => {
    const document = baseDocument();
    const doubles = makeBridge(descriptor("genbank", document, null, 0, null));
    const store = await openStore(doubles);

    expect(store.hasDirtyDocuments()).toBe(false);
    expect(store.dirtyDocumentCount()).toBe(0);
    expect(await store.saveAllForWindowClose()).toEqual({ ok: true });
    expect(await store.closeWithRecoveryForWindow()).toEqual({ ok: true });
    expect(doubles.saveDocument).not.toHaveBeenCalled();
    expect(doubles.autosaveDocument).not.toHaveBeenCalled();
  });

  it("Save All saves every dirty document before the window can close", async () => {
    const { store, doubles } = await openTwoDirtySavedDocs();

    expect(store.hasDirtyDocuments()).toBe(true);
    expect(store.dirtyDocumentCount()).toBe(2);
    const outcome = await store.saveAllForWindowClose();

    expect(outcome).toEqual({ ok: true });
    expect(doubles.saveDocument).toHaveBeenCalledTimes(2);
    const payloads = doubles.saveDocument.mock.calls.map((call) => call[0] as DocumentSavePayload);
    expect(payloads.map((payload) => payload.documentId)).toEqual([TOKEN, SECOND_TOKEN]);
    expect(payloads.map((payload) => payload.document.revision)).toEqual([1, 1]);
    expect(store.dirtyDocumentCount()).toBe(0);
    expect(store.getSnapshot().documents.every((entry) => !entry.dirty)).toBe(true);
  });

  it("Save All keeps the window open when any durable save fails", async () => {
    const { store, doubles } = await openTwoDirtySavedDocs({
      saveDocument: vi.fn(async (payload: DocumentSavePayload) => {
        if (payload.documentId === SECOND_TOKEN) {
          return {
            ok: false as const,
            code: "save-failed" as const,
            message: "The second document could not be saved",
          };
        }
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
      }),
    });

    const outcome = await store.saveAllForWindowClose();

    expect(outcome).toEqual({ ok: false, message: "The second document could not be saved" });
    expect(doubles.saveDocument).toHaveBeenCalledTimes(2);
    expect(store.dirtyDocumentCount()).toBe(1);
    expect(summaryOf(store)?.dirty).toBe(false);
    expect(
      store.getSnapshot().documents.find((entry) => entry.documentId === SECOND_DOCUMENT_ID)?.dirty,
    ).toBe(true);
  });

  it("Close with Recovery journals every dirty saved-target document", async () => {
    const { store, doubles } = await openTwoDirtySavedDocs();

    const outcome = await store.closeWithRecoveryForWindow();

    expect(outcome).toEqual({ ok: true });
    expect(doubles.autosaveDocument).toHaveBeenCalledTimes(2);
    const payloads = doubles.autosaveDocument.mock.calls.map(
      (call) => call[0] as DocumentSavePayload,
    );
    expect(payloads.map((payload) => payload.documentId)).toEqual([TOKEN, SECOND_TOKEN]);
    expect(payloads.map((payload) => payload.document.revision)).toEqual([1, 1]);
    expect(payloads[0]?.history).toEqual(workspaceOf(store).history(DOCUMENT_ID));
    expect(payloads[1]?.history).toEqual(workspaceOf(store).history(SECOND_DOCUMENT_ID));
  });

  it("Close with Recovery refuses before journaling when any dirty document is pathless", async () => {
    const savedDoc = baseDocument();
    const pathlessDoc: MoleculeDocument = {
      ...baseDocument(),
      documentId: SECOND_DOCUMENT_ID,
      name: "Pathless plasmid",
    };
    const firstOpened = descriptor("genbank", savedDoc, null, 0, null);
    const secondOpened: DocumentOpenSuccess = {
      ...descriptor("plain-text", pathlessDoc, null, null, null),
      documentId: SECOND_TOKEN,
    };
    let opens = 0;
    const doubles = makeBridge(null, {
      inspectRecords: vi.fn(async () => (opens++ === 0 ? firstOpened : secondOpened)),
    });
    const store = await openStore(doubles);
    await store.openDocument();
    editDocument(store, DOCUMENT_ID);
    editDocument(store, SECOND_DOCUMENT_ID);

    const outcome = await store.closeWithRecoveryForWindow();

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.message).toContain("no saved file location");
    expect(doubles.autosaveDocument).not.toHaveBeenCalled();
  });

  it("reports saved-location eligibility for whole-window recovery", async () => {
    const { store } = await openTwoDirtySavedDocs();
    expect(store.canCloseDirtyDocumentsWithRecovery()).toBe(true);

    const savedDoc = baseDocument();
    const pathlessDoc: MoleculeDocument = {
      ...baseDocument(),
      documentId: SECOND_DOCUMENT_ID,
      name: "Pathless plasmid",
    };
    const firstOpened = descriptor("genbank", savedDoc, null, 0, null);
    const secondOpened: DocumentOpenSuccess = {
      ...descriptor("plain-text", pathlessDoc, null, null, null),
      documentId: SECOND_TOKEN,
    };
    let opens = 0;
    const doubles = makeBridge(null, {
      inspectRecords: vi.fn(async () => (opens++ === 0 ? firstOpened : secondOpened)),
    });
    const pathlessStore = await openStore(doubles);
    await pathlessStore.openDocument();
    editDocument(pathlessStore, DOCUMENT_ID);
    editDocument(pathlessStore, SECOND_DOCUMENT_ID);

    expect(pathlessStore.canCloseDirtyDocumentsWithRecovery()).toBe(false);
  });

  it("Close with Recovery keeps the window open on a journal refusal", async () => {
    const { store, doubles } = await openTwoDirtySavedDocs({
      autosaveDocument: vi.fn(async () => ({
        ok: false as const,
        code: "autosave-failed" as const,
        message: "The saved target changed since it was opened; no recovery journal was written",
      })),
    });

    const outcome = await store.closeWithRecoveryForWindow();

    expect(outcome).toEqual({
      ok: false,
      message: "The saved target changed since it was opened; no recovery journal was written",
    });
    expect(doubles.autosaveDocument).toHaveBeenCalledTimes(1);
  });

  it("Close with Recovery rejects a journal that does not confirm the current live document", async () => {
    const pending = deferred<DocumentAutosaveSuccess>();
    const { store, doubles } = await openEditedSavedStore({
      autosaveDocument: vi.fn(() => pending.promise),
    });
    const action = store.closeWithRecoveryForWindow();
    await Promise.resolve();
    expect(doubles.autosaveDocument).toHaveBeenCalledTimes(1);

    // A live edit arrives while the journal request is in flight.
    insertAtStart(store, "A");
    pending.resolve({
      ok: true,
      documentId: TOKEN,
      journaled: true,
      revision: 1,
      baseRevision: 0,
      reason: "journal-written",
    });
    const outcome = await action;

    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.message).toContain("changed while its recovery journal");
  });
});

describe("DocumentStore recovery journal confirmation", () => {
  const expectedMessages = {
    tab: {
      missing:
        "No recovery journal was written because the document matches its saved file; it remains open.",
      revision:
        "The recovery journal did not confirm the current document revision; it remains open.",
    },
    window: {
      missing:
        "No recovery journal was written because a document matches its saved file; the window remains open.",
      revision:
        "The recovery journal did not confirm the current document revision; the window remains open.",
    },
  } as const;

  it.each(["tab", "window"] as const)(
    "keeps the %s close path open with the service refusal message when a recovery journal is rejected",
    async (path) => {
      const refusalMessage =
        "The saved target changed before the recovery journal could be written";
      const result = await attemptRecoveryClose(path, async () => ({
        ok: false,
        code: "autosave-failed",
        message: refusalMessage,
        diagnostics: [],
      }));

      expectRecoveryJournalFailureRetainsDirtyDocument(path, result, refusalMessage);
    },
  );

  it.each(["tab", "window"] as const)(
    "keeps the %s close path open when writing the recovery journal throws",
    async (path) => {
      const thrownMessage = "The desktop bridge closed before the recovery journal was written";
      const result = await attemptRecoveryClose(path, async () => {
        throw new Error(thrownMessage);
      });

      expectRecoveryJournalFailureRetainsDirtyDocument(path, result, thrownMessage);
    },
  );

  it.each(["tab", "window"] as const)(
    "keeps the %s close path open when the recovery journal does not confirm a write",
    async (path) => {
      const responses = [
        autosaveSuccess({ journaled: false, reason: "no-changes" }),
        autosaveSuccess({ journaled: false, reason: "journal-written" }),
        autosaveSuccess({ journaled: true, reason: "no-changes" }),
      ];
      for (const response of responses) {
        const result = await attemptRecoveryClose(path, async () => response);
        expectRecoveryJournalFailureRetainsDirtyDocument(
          path,
          result,
          expectedMessages[path].missing,
        );
      }
    },
  );

  it.each(["tab", "window"] as const)(
    "keeps the %s close path open when the recovery journal confirms the wrong revision or base revision",
    async (path) => {
      const responses = [
        autosaveSuccess({ revision: 2, baseRevision: 0 }),
        autosaveSuccess({ revision: 1, baseRevision: 1 }),
      ];
      for (const response of responses) {
        const result = await attemptRecoveryClose(path, async () => response);
        expectRecoveryJournalFailureRetainsDirtyDocument(
          path,
          result,
          expectedMessages[path].revision,
        );
      }
    },
  );

  it.each(["tab", "window"] as const)(
    "accepts a journal confirmation for the %s close path only with the exact revision and base revision",
    async (path) => {
      const result = await attemptRecoveryClose(path, async () => autosaveSuccess());

      expect(result.ok).toBe(true);
      expect(result.message).toBeNull();
      expect(result.doubles.autosaveDocument).toHaveBeenCalledTimes(1);
      if (path === "tab") {
        expect(result.doubles.closeDocument).toHaveBeenCalledWith({ documentId: TOKEN });
        expect(result.store.pendingClose()).toBeNull();
        expect(result.store.getSnapshot().documents).toEqual([]);
      } else {
        expect(result.doubles.closeDocument).not.toHaveBeenCalled();
        expect(summaryOf(result.store)).toMatchObject({
          documentId: DOCUMENT_ID,
          revision: 1,
          savedRevision: 0,
          dirty: true,
        });
      }
    },
  );
});

describe("DocumentStore recovery entries", () => {
  it("lists entries without exposing paths and reports list refusal", async () => {
    const entries = [
      recoveryEntry("recovery-promote", "promote", "newer-unsaved"),
      recoveryEntry("recovery-discard", "discard", "invalid-journal"),
      recoveryEntry("recovery-refuse", "refuse", "target-changed"),
    ];
    const doubles = makeBridge(null, {
      listRecoveryEntries: vi.fn(async () => ({ ok: true as const, entries })),
    });
    installWindow(doubles);
    const store = new DocumentStore();

    const listed = await store.listRecoveryEntries();
    expect(listed).toEqual({ ok: true, entries });
    expect(doubles.listRecoveryEntries).toHaveBeenCalledTimes(1);

    installWindow(
      makeBridge(null, {
        listRecoveryEntries: vi.fn(async () => ({
          ok: false as const,
          code: "recovery-failed" as const,
          message: "Recovery entries could not be listed",
        })),
      }),
    );
    const failed = await new DocumentStore().listRecoveryEntries();
    expect(failed).toEqual({
      ok: false,
      code: "recovery-failed",
      message: "Recovery entries could not be listed",
    });
  });

  it("restores only promote entries and keeps the saved target History baseline", async () => {
    const document = baseDocument();
    const savedBaseline = createRootHistory(document, historyClock("Saved author"));
    const journalHistory = createRootHistory(document, historyClock("Journal author"));
    expect(historyFingerprint(journalHistory)).not.toBe(historyFingerprint(savedBaseline));
    const restore = vi.fn(
      async (): Promise<DocumentOpenSuccess> => ({
        ok: true,
        documentId: TOKEN,
        formatId: "opengene-project",
        document,
        history: journalHistory,
        savedRevision: 0,
        savedHistoryFingerprint: historyFingerprint(savedBaseline),
        recovered: true,
        diagnostics: [],
      }),
    );
    const doubles = makeBridge(null, { restoreRecoveryEntry: restore });
    installWindow(doubles);
    const store = new DocumentStore();

    const restored = await store.restoreRecoveryEntry(
      recoveryEntry("recovery-promote", "promote", "newer-unsaved"),
    );
    expect(restored).toEqual({ ok: true });
    expect(restore).toHaveBeenCalledWith({ recoveryId: "recovery-promote" });
    expect(store.getSnapshot().documents).toHaveLength(1);
    expect(summaryOf(store)).toMatchObject({
      revision: 0,
      savedRevision: 0,
      historyEvents: journalHistory.events.length,
      dirty: true,
    });
    expect(workspaceOf(store).history(DOCUMENT_ID)).toEqual(journalHistory);

    restore.mockClear();
    for (const entry of [
      recoveryEntry("recovery-discard", "discard", "invalid-journal"),
      recoveryEntry("recovery-refuse", "refuse", "target-changed"),
    ]) {
      const refused = await store.restoreRecoveryEntry(entry);
      expect(refused.ok).toBe(false);
    }
    expect(restore).not.toHaveBeenCalled();
  });

  it("reports a per-entry restore refusal without changing existing documents", async () => {
    const document = baseDocument();
    const doubles = makeBridge(descriptor("genbank", document, null, 0, null), {
      restoreRecoveryEntry: vi.fn(async () => ({
        ok: false as const,
        code: "recovery-not-promotable" as const,
        message: "Recovery was refused: target-changed",
      })),
    });
    const store = await openStore(doubles);
    const before = store.getSnapshot().documents;

    const result = await store.restoreRecoveryEntry(
      recoveryEntry("recovery-promote", "promote", "newer-unsaved"),
    );

    expect(result).toEqual({ ok: false, message: "Recovery was refused: target-changed" });
    expect(store.getSnapshot().documents).toEqual(before);
  });

  it("discards only service-approved discard entries and leaves refuse entries untouched", async () => {
    const discard = vi.fn(async (): Promise<OperationResponse> => ({ ok: true }));
    const doubles = makeBridge(null, { discardRecoveryEntry: discard });
    installWindow(doubles);
    const store = new DocumentStore();

    for (const entry of [
      recoveryEntry("recovery-promote", "promote", "newer-unsaved"),
      recoveryEntry("recovery-refuse", "refuse", "target-changed"),
    ]) {
      const refused = await store.discardRecoveryEntry(entry);
      expect(refused.ok).toBe(false);
    }
    expect(discard).not.toHaveBeenCalled();

    const discarded = await store.discardRecoveryEntry(
      recoveryEntry("recovery-discard", "discard", "invalid-journal"),
    );
    expect(discarded).toEqual({ ok: true });
    expect(discard).toHaveBeenCalledWith({ recoveryId: "recovery-discard" });

    discard.mockResolvedValueOnce({
      ok: false as const,
      code: "recovery-failed",
      message: "The recovery journal could not be removed",
      diagnostics: [],
    });
    const failed = await store.discardRecoveryEntry(
      recoveryEntry("recovery-discard-2", "discard", "already-saved"),
    );
    expect(failed).toEqual({ ok: false, message: "The recovery journal could not be removed" });
  });
});

describe("DocumentStore opaque History status", () => {
  it("surfaces the parser's history-not-imported diagnostic on open before any edit", async () => {
    const document = baseDocument();
    const doubles = makeBridge(
      descriptor("snapgene-dna", document, null, 0, null, [HISTORY_WARNING]),
    );
    const store = await openStore(doubles);

    expect(store.getSnapshot().message).toBe(HISTORY_WARNING.message);
    expect(summaryOf(store)).toMatchObject({
      dirty: false,
      revision: 0,
      savedRevision: 0,
      historyWarning: HISTORY_WARNING.message,
    });
    const markup = renderHistoryView(store);
    expect(markup).toContain('role="status"');
    expect(markup).toContain("History packet is present but was not imported");
  });

  it("keeps the opaque History warning when an already-open file is focused again", async () => {
    const document = baseDocument();
    const opened = descriptor("snapgene-dna", document, null, 0, null, [HISTORY_WARNING]);
    const focused = descriptor("snapgene-dna", document, null, 0, null, []);
    const doubles = makeBridge(opened);
    doubles.inspectRecords.mockResolvedValueOnce(opened).mockResolvedValueOnce(focused);
    const store = await openStore(doubles);
    expect(summaryOf(store)?.historyWarning).toBe(HISTORY_WARNING.message);

    await store.openDocument();

    expect(doubles.inspectRecords).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot().message).toContain("Focused");
    expect(summaryOf(store)?.historyWarning).toBe(HISTORY_WARNING.message);
  });

  it("reports genuinely absent History without an opaque-history marker or warning", async () => {
    const doubles = makeBridge(descriptor("snapgene-dna", baseDocument(), null, 0, null, []));
    const store = await openStore(doubles);

    expect(store.getSnapshot().message).toBeNull();
    expect(summaryOf(store)?.historyWarning).toBeUndefined();
  });

  it("surfaces a concise limitation for a valid native History graph without marking an opaque packet", async () => {
    const document = baseDocument();
    const history = createRootHistory(document, historyClock());
    const doubles = makeBridge(
      descriptor("snapgene-dna", document, history, 0, historyFingerprint(history), [
        NATIVE_HISTORY_LIMITATION,
      ]),
    );
    const store = await openStore(doubles);

    expect(store.getSnapshot().message).toBe(
      `History loaded with limitations: ${NATIVE_HISTORY_LIMITATION.message}`,
    );
    expect(summaryOf(store)).toMatchObject({
      dirty: false,
      historyEvents: history.events.length,
    });
    expect(summaryOf(store)?.historyWarning).toBeUndefined();
  });

  it("drops the opaque packet classification after Save As to project and erasing native History", async () => {
    const document = baseDocument();
    const history = createRootHistory(document, historyClock());
    const doubles = makeBridge(
      descriptor("snapgene-dna", document, history, 0, historyFingerprint(history), [
        NATIVE_HISTORY_LIMITATION,
      ]),
    );
    const store = await openStore(doubles);
    expect(store.getSnapshot().message).toBe(
      `History loaded with limitations: ${NATIVE_HISTORY_LIMITATION.message}`,
    );

    await store.saveAs();
    expect(summaryOf(store)?.formatId).toBe("opengene-project");
    expect(store.eraseHistory()).toEqual({ ok: true, history: null });

    const markup = renderHistoryView(store);
    expect(markup).toContain("No History graph is present for this document.");
    expect(markup).not.toContain("History packet is present but was not imported");
    expect(summaryOf(store)).toMatchObject({ historyEvents: null });
    expect(summaryOf(store)?.historyWarning).toBeUndefined();
  });

  it("does not call a complete native History graph without warnings limited", async () => {
    const document = baseDocument();
    const history = createRootHistory(document, historyClock());
    const doubles = makeBridge(
      descriptor("snapgene-dna", document, history, 0, historyFingerprint(history), []),
    );
    const store = await openStore(doubles);

    expect(store.getSnapshot().message).toBeNull();
    expect(summaryOf(store)?.historyWarning).toBeUndefined();
  });

  it("keeps an unsupported native History refusal precise when no graph loads", async () => {
    const doubles = makeBridge(
      descriptor("snapgene-dna", baseDocument(), null, 0, null, [NATIVE_HISTORY_REFUSAL]),
    );
    const store = await openStore(doubles);

    expect(store.getSnapshot().message).toBe(NATIVE_HISTORY_REFUSAL.message);
    expect(summaryOf(store)).toMatchObject({ historyWarning: NATIVE_HISTORY_REFUSAL.message });
  });

  it("keeps the History warning after restoring a journal of an opaque .dna target", async () => {
    const document: MoleculeDocument = { ...baseDocument(), revision: 1 };
    const restored: DocumentOpenSuccess = {
      ...descriptor("snapgene-dna", document, null, 0, null, [HISTORY_WARNING]),
      recovered: true,
    };
    const restore = vi.fn(async () => restored);
    const doubles = makeBridge(null, { restoreRecoveryEntry: restore });
    installWindow(doubles);
    const store = new DocumentStore();

    const outcome = await store.restoreRecoveryEntry(
      recoveryEntry("recovery-opaque", "promote", "newer-unsaved"),
    );

    expect(outcome).toEqual({ ok: true });
    expect(store.getSnapshot().message).toBe(HISTORY_WARNING.message);
    expect(summaryOf(store)?.historyWarning).toBe(HISTORY_WARNING.message);
  });

  it("keeps flat .dna dirty/save behavior and tracks History after Save As to project", async () => {
    const document = baseDocument();
    const saveDocument = vi.fn(
      async (payload: DocumentSavePayload): Promise<DocumentSaveSuccess> => ({
        ok: true,
        documentId: payload.documentId,
        formatId: "snapgene-dna",
        revision: payload.document.revision,
        savedRevision: payload.document.revision,
        savedHistoryFingerprint: historyFingerprint(payload.history),
        savedAt: TIMESTAMP,
        diagnostics: [],
      }),
    );
    const doubles = makeBridge(descriptor("snapgene-dna", document, null, 0, null), {
      saveDocument,
    });
    const store = await openStore(doubles);

    expect(summaryOf(store)).toMatchObject({
      formatId: "snapgene-dna",
      historyEvents: null,
      revision: 0,
      savedRevision: 0,
      dirty: false,
    });

    insertAtStart(store, "GG");
    expect(summaryOf(store)).toMatchObject({
      formatId: "snapgene-dna",
      revision: 1,
      savedRevision: 0,
      dirty: true,
    });
    expect(workspaceOf(store).history(DOCUMENT_ID)).not.toBeNull();

    await store.save();
    expect(summaryOf(store)).toMatchObject({
      formatId: "snapgene-dna",
      revision: 1,
      savedRevision: 1,
      dirty: false,
    });
    store.refresh(true);
    expect(summaryOf(store)?.dirty).toBe(false);

    await store.saveAs();
    expect(summaryOf(store)).toMatchObject({
      formatId: "opengene-project",
      revision: 1,
      savedRevision: 1,
      dirty: false,
    });
    store.refresh(true);
    expect(summaryOf(store)?.dirty).toBe(false);

    expect(store.eraseHistory()).toEqual({ ok: true, history: null });
    expect(summaryOf(store)).toMatchObject({
      formatId: "opengene-project",
      revision: 1,
      dirty: true,
      historyEvents: null,
    });
  });

  it("keeps dirty native History work and its refusal when Main refuses a History-bearing save", async () => {
    const document = baseDocument();
    const history = createRootHistory(document, historyClock());
    const refusal = {
      ok: false as const,
      code: "save-failed" as const,
      message:
        "The save was rejected and no bytes were written: SnapGene .dna saving does not yet support History schema v2",
      diagnostics: [
        {
          code: "repository.history-v2-unsupported",
          path: "$.history",
          severity: "error" as const,
          message: "SnapGene .dna saving does not yet support History schema v2",
        },
      ],
    };
    const saveDocument = vi.fn(async (_payload: DocumentSavePayload) => refusal);
    const doubles = makeBridge(
      descriptor("snapgene-dna", document, history, 0, historyFingerprint(history), [
        NATIVE_HISTORY_LIMITATION,
      ]),
      { saveDocument },
    );
    const store = await openStore(doubles);
    insertAtStart(store, "GG");
    const editedHistory = workspaceOf(store).history(DOCUMENT_ID);
    expect(editedHistory).not.toBeNull();
    expect(summaryOf(store)).toMatchObject({ revision: 1, savedRevision: 0, dirty: true });
    await store.save();

    expect(saveDocument).toHaveBeenCalledTimes(1);
    const payload = saveDocument.mock.calls[0]?.[0] as DocumentSavePayload;
    expect(payload.document.revision).toBe(1);
    expect(payload.document.residues).toBe(`GG${RESIDUES}`);
    expect(payload.history).toEqual(editedHistory);
    expect(store.getSnapshot().message).toBe(refusal.message);
    expect(summaryOf(store)).toMatchObject({
      revision: 1,
      savedRevision: 0,
      dirty: true,
    });
    expect(workspaceOf(store).document(DOCUMENT_ID).residues).toBe(`GG${RESIDUES}`);
    expect(workspaceOf(store).history(DOCUMENT_ID)).toEqual(editedHistory);
  });

  it("keeps dirty work and reports the refusal message when Main refuses a save", async () => {
    const document = baseDocument();
    const refusal = {
      ok: false as const,
      code: "save-failed" as const,
      message:
        "The save was rejected and no bytes were written: The document retains a 0x0B history packet",
      diagnostics: [
        {
          code: "codec.dna.history-write-unsupported",
          path: "$.metadata.snapgene.blockOrder",
          severity: "error" as const,
          message: "The document retains a 0x0B history packet",
        },
      ],
    };
    const saveDocument = vi.fn(async () => refusal);
    const doubles = makeBridge(
      descriptor("snapgene-dna", document, null, 0, null, [HISTORY_WARNING]),
      { saveDocument },
    );
    const store = await openStore(doubles);
    insertAtStart(store, "GG");
    expect(summaryOf(store)).toMatchObject({ revision: 1, savedRevision: 0, dirty: true });

    await store.save();

    expect(saveDocument).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().message).toBe(refusal.message);
    expect(summaryOf(store)).toMatchObject({
      revision: 1,
      savedRevision: 0,
      dirty: true,
      historyWarning: HISTORY_WARNING.message,
    });
  });
});
