import {
  appendSnapshotEvent,
  createRootHistory,
  moleculeDocumentFromDraft,
  withoutActiveDocumentMetadata,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
  type Primer,
  type StableId,
  type Timestamp,
} from "@slapgene/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentStore } from "../../src/renderer/src/document-store";
import {
  emptyHistoryDisplayState,
  hideSelectedOperationPlusAncestors,
  type HistoryDisplayScope,
  type HistoryDisplayState,
} from "../../src/renderer/src/history-display-state";
import { historyFingerprint } from "../../src/shared/history-fingerprint";
import type {
  DocumentFormatId,
  DocumentOpenSuccess,
  DocumentSavePayload,
  DocumentSaveResponse,
  DocumentSaveSuccess,
  SlapGeneBridge,
  RegisterRecoveredAncestorPayload,
} from "../../src/shared/ipc";

/**
 * `DocumentStore` project-only History management over Core's retention and
 * management-undo contracts. Every action is driven through the public store
 * seam against the real authority/workspace pair; the bridge supplies only the
 * opened project and save-point response.
 */

const DOCUMENT_ID = "doc-history-management";
const TOKEN = "token-history-management";
const TIMESTAMP = "2026-01-02T03:04:05.000Z";
const NOW = TIMESTAMP as Timestamp;
const RESIDUES = "ACGTACGTACGT";

function historyClock(): {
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
    author: "SlapGene",
  };
}

function baseDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: DOCUMENT_ID,
    name: "History management project",
    molecule: "dna",
    topology: "circular",
    residues: RESIDUES,
  });
}

interface OpenOptions {
  readonly formatId?: DocumentFormatId;
  readonly history?: "root" | null;
}

function makeBridge(
  formatId: DocumentFormatId,
  document: MoleculeDocument,
  history: HistoryGraph | null,
): SlapGeneBridge {
  return {
    inspectRecords: async () => ({
      ok: true as const,
      documentId: TOKEN,
      formatId,
      document,
      history,
      savedRevision: document.revision,
      savedHistoryFingerprint: formatId === "opengene-project" ? historyFingerprint(history) : null,
      recovered: false,
      diagnostics: [],
    }),
    saveDocument: async (payload: {
      readonly documentId: string;
      readonly document: MoleculeDocument;
      readonly history: HistoryGraph | null;
    }) => ({
      ok: true as const,
      documentId: payload.documentId,
      formatId,
      revision: payload.document.revision,
      savedRevision: payload.document.revision,
      savedHistoryFingerprint: historyFingerprint(payload.history),
      savedAt: TIMESTAMP,
      diagnostics: [],
    }),
  } as unknown as SlapGeneBridge;
}

async function openStore(options: OpenOptions = {}): Promise<DocumentStore> {
  const formatId = options.formatId ?? "opengene-project";
  const document = baseDocument();
  const history = options.history === null ? null : createRootHistory(document, historyClock());
  vi.stubGlobal("window", { slapgene: makeBridge(formatId, document, history) });
  const store = new DocumentStore();
  await store.openDocument();
  return store;
}

function workspaceOf(store: DocumentStore) {
  const workspace = store.currentWorkspace();
  if (workspace === null) throw new Error("workspace was not built");
  return workspace;
}

function summaryOf(store: DocumentStore) {
  return store.getSnapshot().documents.find((entry) => entry.documentId === DOCUMENT_ID);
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

async function openEditedProject(): Promise<DocumentStore> {
  const store = await openStore();
  insertAtStart(store, "GG");
  insertAtStart(store, "TT");
  await store.save();
  expect(summaryOf(store)?.dirty).toBe(false);
  expect(workspaceOf(store).document(DOCUMENT_ID).revision).toBe(2);
  return store;
}

function displayHiding(
  store: DocumentStore,
  history: HistoryGraph,
  eventId: string,
): { readonly display: HistoryDisplayState } {
  const scope: HistoryDisplayScope = { documentId: DOCUMENT_ID, paneId: "primary" };
  const display = hideSelectedOperationPlusAncestors(
    emptyHistoryDisplayState(),
    history,
    scope,
    eventId,
  );
  store.setHistoryDisplayState(display);
  return { display };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

type SaveWithReconciliation = DocumentSaveSuccess & {
  readonly reconciled?: {
    readonly document: MoleculeDocument;
    readonly history: HistoryGraph | null;
  };
};

function nativeDerivedProjectDocument(): MoleculeDocument {
  const base = baseDocument();
  const metadata = base.metadata as Record<string, unknown>;
  return {
    ...base,
    metadata: {
      ...metadata,
      historyNativePreservation: { marker: "native-derived-context" },
      snapgene: {
        blockOrder: [
          { role: "raw", type: 0x07, label: "history-tree", payloadBase64: "TREE_RAW_ADOPT" },
          { role: "raw", type: 0x0b, label: "history-node", payloadBase64: "NODE_RAW_ADOPT" },
          { role: "dna", type: 0x00, label: "dna", payloadBase64: "KEEP_DOCUMENT" },
        ],
      },
    },
  };
}

function rawNativeBlock(document: MoleculeDocument): boolean {
  const metadata = document.metadata as Record<string, unknown>;
  const snapgene = metadata["snapgene"];
  if (typeof snapgene !== "object" || snapgene === null || Array.isArray(snapgene)) return false;
  const blockOrder = (snapgene as Record<string, unknown>)["blockOrder"];
  if (!Array.isArray(blockOrder)) return false;
  return blockOrder.some((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return false;
    const record = entry as Record<string, unknown>;
    return record["role"] === "raw" && (record["type"] === 0x07 || record["type"] === 0x0b);
  });
}

function sanitizedForBridge(payload: DocumentSavePayload): {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
  readonly changed: boolean;
} {
  const document = withoutActiveDocumentMetadata(payload.document);
  let changed = document !== payload.document;
  const history =
    payload.history === null
      ? null
      : (() => {
          const states = payload.history.states.map((state) => {
            if (state.kind !== "snapshot" || state.availability !== "available") return state;
            const nextDocument =
              state.stateId === payload.history?.currentStateId
                ? document
                : withoutActiveDocumentMetadata(state.document);
            if (nextDocument !== state.document) changed = true;
            return nextDocument === state.document ? state : { ...state, document: nextDocument };
          });
          return changed ? { ...payload.history, states } : payload.history;
        })();
  return { document, history, changed };
}

function reconciliationBridge(
  document: MoleculeDocument,
  history: HistoryGraph,
  overrides: {
    readonly malformed?: boolean;
    readonly saveAsFormat?: DocumentFormatId;
  } = {},
): SlapGeneBridge {
  const save = async (payload: DocumentSavePayload): Promise<DocumentSaveResponse> => {
    const sanitized = sanitizedForBridge(payload);
    const formatId = overrides.saveAsFormat ?? "opengene-project";
    const success: SaveWithReconciliation = {
      ok: true,
      documentId: payload.documentId,
      formatId,
      revision: payload.document.revision,
      savedRevision: payload.document.revision,
      savedHistoryFingerprint: historyFingerprint(sanitized.history),
      savedAt: TIMESTAMP,
      diagnostics: [],
      ...(sanitized.changed
        ? { reconciled: { document: sanitized.document, history: sanitized.history } }
        : {}),
    };
    if (overrides.malformed === true) {
      return {
        ...success,
        reconciled: {
          document: { ...sanitized.document, residues: "!!!" },
          history: sanitized.history,
        },
      };
    }
    return success;
  };
  return {
    inspectRecords: async () => ({
      ok: true as const,
      documentId: TOKEN,
      formatId: "opengene-project" as const,
      document,
      history,
      savedRevision: document.revision,
      savedHistoryFingerprint: historyFingerprint(history),
      recovered: false,
      diagnostics: [],
    }),
    saveDocument: save,
    saveDocumentAs: save,
  } as unknown as SlapGeneBridge;
}

async function openNativeDerivedProject(
  overrides: {
    readonly malformed?: boolean;
    readonly saveAsFormat?: DocumentFormatId;
  } = {},
): Promise<{ readonly store: DocumentStore; readonly history: HistoryGraph }> {
  const document = nativeDerivedProjectDocument();
  const history = createRootHistory(document, historyClock());
  vi.stubGlobal("window", { slapgene: reconciliationBridge(document, history, overrides) });
  const store = new DocumentStore();
  await store.openDocument();
  return { store, history };
}

async function dirtyTrimmedNativeProject(
  overrides: {
    readonly malformed?: boolean;
    readonly saveAsFormat?: DocumentFormatId;
  } = {},
): Promise<{ readonly store: DocumentStore; readonly surfaceId: string }> {
  const { store } = await openNativeDerivedProject(overrides);
  const workspace = workspaceOf(store);
  const surfaceId = `${DOCUMENT_ID}::sequence`;
  expect(
    workspace.selectRange(DOCUMENT_ID, surfaceId, [{ kind: "range", start: 1, end: 3 }]).status,
  ).toBe("accepted");
  insertAtStart(store, "GG");
  expect(store.trimHistoryByDepth(0).ok).toBe(true);
  expect(summaryOf(store)?.dirty).toBe(true);
  expect(workspace.document(DOCUMENT_ID).metadata["historyNativePreservation"]).toBeDefined();
  expect(rawNativeBlock(workspace.document(DOCUMENT_ID))).toBe(true);
  return { store, surfaceId };
}

describe("DocumentStore reconciled save adoption", () => {
  it("adopts sanitized project document and History after a trim save and keeps management undo", async () => {
    const { store, surfaceId } = await dirtyTrimmedNativeProject();
    const workspace = workspaceOf(store);
    const beforeSelection = workspace.selection(DOCUMENT_ID, surfaceId);
    const beforeRevision = workspace.document(DOCUMENT_ID).revision;
    const preSaveHistory = workspace.history(DOCUMENT_ID);
    expect(preSaveHistory).not.toBeNull();
    if (preSaveHistory === null) return;
    expect(JSON.stringify(preSaveHistory)).toContain("historyNativePreservation");

    await store.save();

    expect(summaryOf(store)).toMatchObject({
      revision: beforeRevision,
      savedRevision: beforeRevision,
      dirty: false,
    });
    const adoptedDocument = workspace.document(DOCUMENT_ID);
    expect(adoptedDocument.metadata["historyNativePreservation"]).toBeUndefined();
    expect(rawNativeBlock(adoptedDocument)).toBe(false);
    const adoptedHistory = workspace.history(DOCUMENT_ID);
    expect(adoptedHistory).not.toBeNull();
    if (adoptedHistory === null) return;
    expect(JSON.stringify(adoptedHistory)).not.toContain("historyNativePreservation");
    expect(JSON.stringify(adoptedHistory)).not.toContain("TREE_RAW_ADOPT");
    expect(JSON.stringify(adoptedHistory)).not.toContain("NODE_RAW_ADOPT");
    expect(workspace.selection(DOCUMENT_ID, surfaceId)).toEqual(beforeSelection);
    expect(store.canUndoHistoryManagement()).toBe(true);
    expect(workspace.session(DOCUMENT_ID).canUndo()).toBe(true);

    const undone = store.undoHistoryManagement();
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(JSON.stringify(undone.history)).not.toContain("historyNativePreservation");
    expect(rawNativeBlock(workspace.document(DOCUMENT_ID))).toBe(false);
    expect(summaryOf(store)?.dirty).toBe(true);
    const redone = store.redoHistoryManagement();
    expect(redone.ok).toBe(true);
    expect(summaryOf(store)?.dirty).toBe(false);

    const erased = store.eraseHistory();
    expect(erased).toEqual({ ok: true, history: null });
    expect(summaryOf(store)?.dirty).toBe(true);
    await store.save();
    expect(summaryOf(store)?.dirty).toBe(false);
    expect(workspace.history(DOCUMENT_ID)).toBeNull();
  });

  it("adopts sanitized project state after an erase save and restores sanitized management History", async () => {
    const { store } = await openNativeDerivedProject();
    const workspace = workspaceOf(store);
    insertAtStart(store, "GG");
    expect(store.eraseHistory()).toEqual({ ok: true, history: null });
    expect(summaryOf(store)?.dirty).toBe(true);

    await store.save();

    expect(summaryOf(store)).toMatchObject({ dirty: false });
    expect(workspace.history(DOCUMENT_ID)).toBeNull();
    expect(workspace.document(DOCUMENT_ID).metadata["historyNativePreservation"]).toBeUndefined();
    expect(rawNativeBlock(workspace.document(DOCUMENT_ID))).toBe(false);

    const restored = store.undoHistoryManagement();
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.history).not.toBeNull();
    expect(JSON.stringify(restored.history)).not.toContain("historyNativePreservation");
    expect(JSON.stringify(restored.history)).not.toContain("TREE_RAW_ADOPT");
    expect(rawNativeBlock(workspace.document(DOCUMENT_ID))).toBe(false);
    expect(summaryOf(store)?.dirty).toBe(true);
    const redo = store.redoHistoryManagement();
    expect(redo).toEqual({ ok: true, history: null });
    expect(summaryOf(store)?.dirty).toBe(false);
  });

  it("leaves dirty state and authority untouched when a successful save carries malformed reconciled state", async () => {
    const { store } = await dirtyTrimmedNativeProject({ malformed: true });
    const workspace = workspaceOf(store);
    const beforeDocument = JSON.stringify(workspace.document(DOCUMENT_ID));
    const beforeHistory = JSON.stringify(workspace.history(DOCUMENT_ID));
    const beforeSummary = summaryOf(store);

    await store.save();

    expect(summaryOf(store)).toEqual(beforeSummary);
    expect(summaryOf(store)?.dirty).toBe(true);
    expect(JSON.stringify(workspace.document(DOCUMENT_ID))).toBe(beforeDocument);
    expect(JSON.stringify(workspace.history(DOCUMENT_ID))).toBe(beforeHistory);
    expect(store.getSnapshot().message).not.toBeNull();
  });

  it("applies reconciled state on Save As while adopting the new format", async () => {
    const { store } = await dirtyTrimmedNativeProject({ saveAsFormat: "opengene-project" });
    const workspace = workspaceOf(store);

    await store.saveAs();

    expect(summaryOf(store)).toMatchObject({ formatId: "opengene-project", dirty: false });
    expect(workspace.document(DOCUMENT_ID).metadata["historyNativePreservation"]).toBeUndefined();
    expect(rawNativeBlock(workspace.document(DOCUMENT_ID))).toBe(false);
  });

  it("keeps a History-management change made while its save is in flight", async () => {
    const { store } = await dirtyTrimmedNativeProject();
    const workspace = workspaceOf(store);
    const bridge = window.slapgene;
    if (bridge === undefined) throw new Error("expected bridge");
    const originalSave = (payload: DocumentSavePayload): Promise<DocumentSaveResponse> =>
      bridge.saveDocument(payload);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let saveStarted = false;
    vi.stubGlobal("window", {
      slapgene: {
        ...bridge,
        saveDocument: async (payload: DocumentSavePayload): Promise<DocumentSaveResponse> => {
          saveStarted = true;
          await gate;
          return originalSave(payload);
        },
      },
    });

    const saving = store.save();
    expect(saveStarted).toBe(true);
    expect(store.eraseHistory()).toEqual({ ok: true, history: null });
    release();
    await saving;

    expect(workspace.history(DOCUMENT_ID)).toBeNull();
    expect(summaryOf(store)?.dirty).toBe(true);
  });

  it("leaves the savepoint untouched when a stale-context save reports inconsistent History", async () => {
    const { store } = await dirtyTrimmedNativeProject();
    const workspace = workspaceOf(store);
    const bridge = window.slapgene;
    if (bridge === undefined) throw new Error("expected bridge");
    const originalSave = (payload: DocumentSavePayload): Promise<DocumentSaveResponse> =>
      bridge.saveDocument(payload);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal("window", {
      slapgene: {
        ...bridge,
        saveDocument: async (payload: DocumentSavePayload): Promise<DocumentSaveResponse> => {
          await gate;
          const response = await originalSave(payload);
          if (!response.ok || response.reconciled === undefined) return response;
          const mismatchDocument: MoleculeDocument = {
            ...response.reconciled.document,
            residues: "TTTT",
          };
          const mismatchHistory = createRootHistory(mismatchDocument, historyClock());
          return {
            ...response,
            savedHistoryFingerprint: historyFingerprint(mismatchHistory),
            reconciled: { document: response.reconciled.document, history: mismatchHistory },
          };
        },
      },
    });

    const before = summaryOf(store);
    const saving = store.save();
    insertAtStart(store, "TT");
    release();
    await saving;

    expect(before?.savedRevision).toBe(0);
    expect(summaryOf(store)?.savedRevision).toBe(before?.savedRevision);
    expect(summaryOf(store)?.dirty).toBe(true);
    expect(store.getSnapshot().message).not.toBeNull();
    expect(workspace.document(DOCUMENT_ID).revision).toBe(2);
  });
});

describe("DocumentStore History management", () => {
  it("trims project History while keeping molecular revision, undo state and display state", async () => {
    const store = await openEditedProject();
    const workspace = workspaceOf(store);
    const beforeHistory = workspace.history(DOCUMENT_ID);
    if (beforeHistory === null) throw new Error("expected seeded project History");
    const beforeDocument = workspace.document(DOCUMENT_ID);
    const { display } = displayHiding(store, beforeHistory, beforeHistory.events[0]!.id);
    const generationBefore = store.getSnapshot().generation;

    const trimmed = store.trimHistoryByDepth(1);
    expect(trimmed.ok).toBe(true);
    if (!trimmed.ok) throw new Error("expected accepted trim");
    expect(trimmed.history?.events.length).toBeLessThan(beforeHistory.events.length);
    expect(workspace.history(DOCUMENT_ID)).toEqual(trimmed.history);
    expect(workspace.document(DOCUMENT_ID)).toEqual(beforeDocument);
    expect(workspace.document(DOCUMENT_ID).revision).toBe(beforeDocument.revision);
    expect(workspace.session(DOCUMENT_ID).canUndo()).toBe(true);
    expect(workspace.session(DOCUMENT_ID).canRedo()).toBe(false);
    expect(store.historyDisplayState()).toBe(display);
    expect(store.getSnapshot().generation).toBe(generationBefore);
    expect(summaryOf(store)).toMatchObject({
      revision: beforeDocument.revision,
      historyEvents: trimmed.history?.events.length,
      dirty: true,
    });
    expect(store.canUndoHistoryManagement()).toBe(true);
    expect(store.canRedoHistoryManagement()).toBe(false);

    const undone = store.undoHistoryManagement();
    expect(undone.ok).toBe(true);
    if (!undone.ok) throw new Error("expected accepted management undo");
    expect(undone.history).toEqual(beforeHistory);
    expect(workspace.document(DOCUMENT_ID)).toEqual(beforeDocument);
    expect(summaryOf(store)).toMatchObject({
      revision: beforeDocument.revision,
      historyEvents: beforeHistory.events.length,
      dirty: false,
    });
    expect(store.canUndoHistoryManagement()).toBe(false);
    expect(store.canRedoHistoryManagement()).toBe(true);
  });

  it("erases a selected project operation and its ancestors without changing molecular state", async () => {
    const store = await openEditedProject();
    const workspace = workspaceOf(store);
    const beforeHistory = workspace.history(DOCUMENT_ID);
    if (beforeHistory === null) throw new Error("expected seeded project History");
    const beforeDocument = workspace.document(DOCUMENT_ID);
    const { display } = displayHiding(store, beforeHistory, beforeHistory.events[0]!.id);
    const firstEditId = beforeHistory.events[1]!.id;

    const erased = store.eraseHistoryEventAndAncestors(firstEditId);
    expect(erased.ok).toBe(true);
    if (!erased.ok) throw new Error("expected accepted operation erase");
    expect(erased.history).not.toBeNull();
    expect(erased.history?.events.some((event) => event.id === firstEditId)).toBe(false);
    expect(workspace.history(DOCUMENT_ID)).toEqual(erased.history);
    expect(workspace.document(DOCUMENT_ID)).toEqual(beforeDocument);
    expect(workspace.session(DOCUMENT_ID).canUndo()).toBe(true);
    expect(workspace.session(DOCUMENT_ID).canRedo()).toBe(false);
    expect(store.historyDisplayState()).toBe(display);
    expect(summaryOf(store)?.revision).toBe(beforeDocument.revision);
    expect(summaryOf(store)?.historyEvents).toBe(erased.history?.events.length);
    expect(summaryOf(store)?.dirty).toBe(true);
  });

  it("erases project History to null and restores it through separate management undo and redo", async () => {
    const store = await openStore();
    const workspace = workspaceOf(store);
    const originalHistory = workspace.history(DOCUMENT_ID);
    if (originalHistory === null) throw new Error("expected seeded project History");
    const beforeDocument = workspace.document(DOCUMENT_ID);
    const { display } = displayHiding(store, originalHistory, originalHistory.events[0]!.id);
    expect(summaryOf(store)).toMatchObject({
      revision: beforeDocument.revision,
      historyEvents: originalHistory.events.length,
      dirty: false,
    });

    const erased = store.eraseHistory();
    expect(erased).toEqual({ ok: true, history: null });
    expect(workspace.history(DOCUMENT_ID)).toBeNull();
    expect(workspace.document(DOCUMENT_ID)).toEqual(beforeDocument);
    expect(workspace.session(DOCUMENT_ID).canUndo()).toBe(false);
    expect(workspace.session(DOCUMENT_ID).canRedo()).toBe(false);
    expect(store.historyDisplayState()).toBe(display);
    expect(summaryOf(store)).toMatchObject({
      revision: beforeDocument.revision,
      historyEvents: null,
      dirty: true,
    });
    expect(store.canUndoHistoryManagement()).toBe(true);
    expect(store.canRedoHistoryManagement()).toBe(false);

    const restored = store.undoHistoryManagement();
    expect(restored.ok).toBe(true);
    if (!restored.ok) throw new Error("expected accepted management undo");
    expect(restored.history).toEqual(originalHistory);
    expect(workspace.history(DOCUMENT_ID)).toEqual(originalHistory);
    expect(workspace.document(DOCUMENT_ID).revision).toBe(beforeDocument.revision);
    expect(summaryOf(store)).toMatchObject({
      historyEvents: originalHistory.events.length,
      dirty: false,
    });
    expect(store.canUndoHistoryManagement()).toBe(false);
    expect(store.canRedoHistoryManagement()).toBe(true);
    expect(store.historyDisplayState()).toBe(display);

    const redone = store.redoHistoryManagement();
    expect(redone).toEqual({ ok: true, history: null });
    expect(workspace.history(DOCUMENT_ID)).toBeNull();
    expect(workspace.document(DOCUMENT_ID).revision).toBe(beforeDocument.revision);
    expect(summaryOf(store)).toMatchObject({
      historyEvents: null,
      dirty: true,
    });
    expect(store.canUndoHistoryManagement()).toBe(true);
    expect(store.canRedoHistoryManagement()).toBe(false);
    expect(store.historyDisplayState()).toBe(display);
  });

  it("refuses every management action for a flat-format document", async () => {
    const store = await openStore({ formatId: "genbank" });
    const workspace = workspaceOf(store);
    const originalHistory = workspace.history(DOCUMENT_ID);
    if (originalHistory === null) throw new Error("expected seeded document History");
    const beforeDocument = workspace.document(DOCUMENT_ID);
    const beforeSnapshot = store.getSnapshot();
    const eventId = originalHistory.events[0]!.id;

    const results = [
      store.trimHistoryByDepth(0),
      store.eraseHistoryEventAndAncestors(eventId),
      store.eraseHistory(),
      store.undoHistoryManagement(),
      store.redoHistoryManagement(),
    ];
    for (const result of results) {
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("expected flat format refusal");
      expect(result).toMatchObject({ code: "not-project", refusal: null });
      expect(result.message).toContain("SlapGene projects");
    }
    expect(store.canUndoHistoryManagement()).toBe(false);
    expect(store.canRedoHistoryManagement()).toBe(false);
    expect(workspace.history(DOCUMENT_ID)).toEqual(originalHistory);
    expect(workspace.document(DOCUMENT_ID)).toEqual(beforeDocument);
    expect(store.getSnapshot()).toEqual(beforeSnapshot);
  });

  it("refuses invalid trim input and unknown erase events without touching state", async () => {
    const store = await openEditedProject();
    const workspace = workspaceOf(store);
    const beforeHistory = workspace.history(DOCUMENT_ID);
    if (beforeHistory === null) throw new Error("expected seeded project History");
    const beforeDocument = workspace.document(DOCUMENT_ID);
    const beforeSnapshot = store.getSnapshot();

    for (const depth of [
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      const result = store.trimHistoryByDepth(depth);
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error("expected invalid trim refusal");
      expect(result).toMatchObject({ code: "invalid-input", refusal: null });
      expect(result.message).toContain("non-negative safe integer");
    }
    const emptyEvent = store.eraseHistoryEventAndAncestors("   ");
    expect(emptyEvent).toMatchObject({ ok: false, code: "invalid-input", refusal: null });
    const unknownEvent = store.eraseHistoryEventAndAncestors("missing-event");
    expect(unknownEvent).toMatchObject({
      ok: false,
      code: "refused",
      refusal: "history-retention.unknown-event",
    });

    expect(workspace.history(DOCUMENT_ID)).toEqual(beforeHistory);
    expect(workspace.document(DOCUMENT_ID)).toEqual(beforeDocument);
    expect(store.canUndoHistoryManagement()).toBe(false);
    expect(store.canRedoHistoryManagement()).toBe(false);
    expect(store.getSnapshot()).toEqual(beforeSnapshot);

    const emptyStore = new DocumentStore();
    expect(emptyStore.trimHistoryByDepth(0)).toMatchObject({
      ok: false,
      code: "no-document",
      refusal: null,
    });
    expect(emptyStore.eraseHistory()).toMatchObject({ ok: false, code: "no-document" });
    expect(emptyStore.canUndoHistoryManagement()).toBe(false);
    expect(emptyStore.canRedoHistoryManagement()).toBe(false);
  });

  it("keeps molecular undo and redo separate from History-management undo and redo", async () => {
    const store = await openStore();
    const workspace = workspaceOf(store);
    const originalResidues = workspace.document(DOCUMENT_ID).residues;
    insertAtStart(store, "GG");
    const editedDocument = workspace.document(DOCUMENT_ID);
    const editedHistory = workspace.history(DOCUMENT_ID);
    if (editedHistory === null) throw new Error("expected edited History");
    expect(editedDocument.revision).toBe(1);
    expect(workspace.session(DOCUMENT_ID).canUndo()).toBe(true);
    expect(workspace.session(DOCUMENT_ID).canRedo()).toBe(false);

    const trimmed = store.trimHistoryByDepth(0);
    expect(trimmed.ok).toBe(true);
    if (!trimmed.ok) throw new Error("expected accepted trim");
    expect(trimmed.history?.events.length).toBeLessThan(editedHistory.events.length);
    expect(workspace.document(DOCUMENT_ID)).toEqual(editedDocument);
    expect(workspace.session(DOCUMENT_ID).canUndo()).toBe(true);
    expect(workspace.session(DOCUMENT_ID).canRedo()).toBe(false);
    expect(store.canUndoHistoryManagement()).toBe(true);

    const undone = store.undoHistoryManagement();
    expect(undone.ok).toBe(true);
    if (!undone.ok) throw new Error("expected accepted management undo");
    expect(undone.history).toEqual(editedHistory);
    expect(workspace.document(DOCUMENT_ID).revision).toBe(1);
    expect(workspace.session(DOCUMENT_ID).canUndo()).toBe(true);
    expect(store.canRedoHistoryManagement()).toBe(true);

    const redone = store.redoHistoryManagement();
    expect(redone.ok).toBe(true);
    expect(workspace.document(DOCUMENT_ID).revision).toBe(1);
    expect(workspace.session(DOCUMENT_ID).canUndo()).toBe(true);
    expect(workspace.session(DOCUMENT_ID).canRedo()).toBe(false);

    const restored = store.undoHistoryManagement();
    expect(restored.ok).toBe(true);
    expect(workspace.document(DOCUMENT_ID).revision).toBe(1);
    expect(workspace.session(DOCUMENT_ID).canUndo()).toBe(true);

    store.undo();
    expect(workspace.document(DOCUMENT_ID).residues).toBe(originalResidues);
    expect(workspace.document(DOCUMENT_ID).revision).toBe(2);
    expect(workspace.session(DOCUMENT_ID).canRedo()).toBe(true);
    expect(store.canUndoHistoryManagement()).toBe(false);
    expect(store.canRedoHistoryManagement()).toBe(false);

    store.redo();
    expect(workspace.document(DOCUMENT_ID).residues).toBe(editedDocument.residues);
    expect(workspace.document(DOCUMENT_ID).revision).toBe(3);
    expect(workspace.session(DOCUMENT_ID).canRedo()).toBe(false);
    expect(store.canUndoHistoryManagement()).toBe(false);
    expect(store.canRedoHistoryManagement()).toBe(false);
  });
});

function recordedPrimer(id: string, name: string, sequence: string): Primer {
  return {
    id,
    name,
    sequence,
    notes: "recorded at the root event",
    color: "#00AA88",
    phosphorylated5Prime: true,
    dateAdded: NOW,
    metadata: { recorded: true },
  };
}

function historyRecoveryFixture(): {
  readonly sourceDocument: MoleculeDocument;
  readonly rootDocument: MoleculeDocument;
  readonly rootEventId: string;
  readonly history: HistoryGraph;
  readonly rootPrimer: Primer;
} {
  const rootPrimer = recordedPrimer("primer-fwd", "Fwd primer", "ACGT");
  const rootDocument = moleculeDocumentFromDraft({
    documentId: DOCUMENT_ID,
    name: "Recovered source",
    molecule: "dna",
    topology: "circular",
    residues: RESIDUES,
    primers: [rootPrimer],
  });
  const sourceDocument = {
    ...moleculeDocumentFromDraft({
      documentId: DOCUMENT_ID,
      name: "History product",
      molecule: "dna",
      topology: "circular",
      residues: `${RESIDUES}AA`,
    }),
    revision: 1,
  };
  const clock = historyClock();
  const root = createRootHistory(rootDocument, clock);
  const history = appendSnapshotEvent(root, {
    inputDocument: rootDocument,
    outputDocument: sourceDocument,
    label: "Keep product, remove primer record",
    parameters: {},
    clock,
  });
  return {
    sourceDocument,
    rootDocument,
    rootEventId: root.currentEventId,
    history,
    rootPrimer,
  };
}

function multiOutputHistoryFixture(): {
  readonly sourceDocument: MoleculeDocument;
  readonly duplicateDocument: MoleculeDocument;
  readonly rootDocument: MoleculeDocument;
  readonly sharedPrimer: Primer;
  readonly rootEventId: string;
  readonly multiEventId: string;
  readonly firstStateId: string;
  readonly secondStateId: string;
  readonly distinctStateId: string;
  readonly history: HistoryGraph;
} {
  const rootPrimer = recordedPrimer("primer-root", "Root primer", "ACGT");
  const sharedPrimer = recordedPrimer("primer-shared", "Shared primer", "ACGTA");
  const distinctPrimer = recordedPrimer("primer-distinct", "Distinct primer", "TTTT");
  const rootDocument = {
    ...baseDocument(),
    name: "Root vector",
    primers: [rootPrimer],
  };
  const duplicateDocument = {
    ...baseDocument(),
    revision: 1,
    name: "Duplicate output",
    residues: RESIDUES,
    primers: [sharedPrimer],
  };
  const duplicateDocumentCopy = {
    ...baseDocument(),
    revision: 1,
    name: "Duplicate output",
    residues: RESIDUES,
    primers: [{ ...sharedPrimer }],
  };
  const distinctDocument = {
    ...baseDocument(),
    revision: 1,
    name: "Distinct output",
    residues: `${RESIDUES}TT`,
    primers: [distinctPrimer],
  };
  const sourceDocument = {
    ...baseDocument(),
    revision: 2,
    name: "Multi product",
    residues: RESIDUES,
    primers: [],
  };
  const available = (
    stateId: string,
    sourceId: string,
    document: MoleculeDocument,
  ): HistoryState => ({
    kind: "snapshot",
    availability: "available",
    stateId,
    sourceId,
    documentId: document.documentId,
    revision: document.revision,
    document,
  });
  const rootState = available("state-root", "source-root", rootDocument);
  const firstState = available("state-first", "source-first", duplicateDocument);
  const secondState = available("state-second", "source-second", duplicateDocumentCopy);
  const distinctState = available("state-distinct", "source-distinct", distinctDocument);
  const productState = available("state-product", "source-product", sourceDocument);
  const occurrence = (occurrenceId: string, state: HistoryState) => ({
    occurrenceId,
    stateId: state.stateId,
    sourceId: state.sourceId,
    revision: state.revision,
    role: null,
    contribution: null,
  });
  const eventRecord = (
    id: string,
    revision: number,
    label: string,
    parents: readonly string[],
    children: readonly string[],
    inputs: readonly HistoryEvent["inputs"][number][],
    outputs: readonly HistoryState[],
  ): HistoryEvent => ({
    id,
    branchId: "branch-main",
    parents,
    children,
    operation: {
      operationId: `${id}-operation`,
      label,
      parameters: {},
      execution: parents.length === 0 ? { kind: "root" } : { kind: "unavailable", reason: null },
    },
    author: "SlapGene",
    timestamp: NOW,
    revision,
    inputs,
    outputStateIds: outputs.map((state) => state.stateId),
    legacyBlocks: [],
  });
  const history: HistoryGraph = {
    schemaVersion: 2,
    documentId: DOCUMENT_ID,
    states: [rootState, firstState, secondState, distinctState, productState],
    events: [
      eventRecord("event-root", 0, "Initial", [], ["event-multi"], [], [rootState]),
      eventRecord(
        "event-multi",
        1,
        "Multi output",
        ["event-root"],
        ["event-product"],
        [occurrence("occ-multi", rootState)],
        [firstState, secondState, distinctState],
      ),
      eventRecord(
        "event-product",
        2,
        "Current product",
        ["event-multi"],
        [],
        [occurrence("occ-product", firstState)],
        [productState],
      ),
    ],
    branches: [{ id: "branch-main", name: "main", headEventId: "event-product", createdAt: NOW }],
    currentBranchId: "branch-main",
    currentEventId: "event-product",
    currentStateId: productState.stateId,
  };
  return {
    sourceDocument,
    duplicateDocument,
    rootDocument,
    sharedPrimer,
    rootEventId: "event-root",
    multiEventId: "event-multi",
    firstStateId: firstState.stateId,
    secondStateId: secondState.stateId,
    distinctStateId: distinctState.stateId,
    history,
  };
}

function historyActionBridge(
  sourceDocument: MoleculeDocument,
  history: HistoryGraph,
  register: (payload: RegisterRecoveredAncestorPayload) => Promise<DocumentOpenSuccess>,
): SlapGeneBridge {
  let recovered = 0;
  return {
    inspectRecords: async () => ({
      ok: true as const,
      documentId: TOKEN,
      formatId: "opengene-project" as const,
      document: sourceDocument,
      history,
      savedRevision: sourceDocument.revision,
      savedHistoryFingerprint: historyFingerprint(history),
      recovered: false,
      diagnostics: [],
    }),
    registerRecoveredAncestor: async (payload: RegisterRecoveredAncestorPayload) => {
      recovered += 1;
      return register(payload).then((response) =>
        response.ok
          ? { ...response, documentId: `recovered-token-${String(recovered)}` }
          : response,
      );
    },
  } as unknown as SlapGeneBridge;
}

describe("DocumentStore History ancestor recovery and primer inspection", () => {
  it("opens one separate dirty pathless recovered tab without changing the source", async () => {
    const fixture = historyRecoveryFixture();
    const registered: RegisterRecoveredAncestorPayload[] = [];
    const bridge = historyActionBridge(fixture.sourceDocument, fixture.history, async (payload) => {
      registered.push(payload);
      return {
        ok: true,
        documentId: "recovered-token",
        formatId: "snapgene-dna",
        document: payload.document,
        history: payload.history,
        savedRevision: null,
        savedHistoryFingerprint: null,
        recovered: false,
        diagnostics: [],
      };
    });
    vi.stubGlobal("window", { slapgene: bridge });
    const store = new DocumentStore();
    await store.openDocument();
    const workspace = workspaceOf(store);
    const sourceBefore = JSON.stringify(workspace.document(DOCUMENT_ID));
    const historyBefore = JSON.stringify(workspace.history(DOCUMENT_ID));

    const result = await store.recoverHistoryAncestor(DOCUMENT_ID, {
      eventId: fixture.rootEventId,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.message);
    expect(result.trimStatus).toBe("unknown");
    expect(result.dirty).toBe(true);
    expect(registered).toHaveLength(1);
    const payload = registered[0]!;
    expect(payload.document.documentId).not.toBe(DOCUMENT_ID);
    expect(payload.history.documentId).toBe(payload.document.documentId);
    expect(payload.history.events).toHaveLength(1);
    expect(payload.history.events[0]?.id).not.toBe(fixture.rootEventId);
    expect(payload.document).toEqual({
      ...fixture.rootDocument,
      documentId: payload.document.documentId,
    });
    expect(payload.document.primers).toEqual([fixture.rootPrimer]);

    const recoveredId = payload.document.documentId;
    expect(workspace.isOpen(recoveredId)).toBe(true);
    expect(workspace.document(recoveredId)).toEqual(payload.document);
    expect(workspace.history(recoveredId)).toEqual(payload.history);
    expect(JSON.stringify(workspace.document(DOCUMENT_ID))).toBe(sourceBefore);
    expect(JSON.stringify(workspace.history(DOCUMENT_ID))).toBe(historyBefore);
    const snapshot = store.getSnapshot();
    expect(snapshot.activeDocumentId).toBe(recoveredId);
    expect(snapshot.documents).toHaveLength(2);
    expect(snapshot.documents.find((entry) => entry.documentId === DOCUMENT_ID)?.dirty).toBe(false);
    expect(snapshot.documents.find((entry) => entry.documentId === recoveredId)).toMatchObject({
      name: "Recovered source",
      savedRevision: null,
      dirty: true,
      historyEvents: 1,
    });
    expect(snapshot.message).toContain("trim status not recorded");
  });

  it("keeps an actually dirty source document and its unsaved History unchanged on recovery", async () => {
    const fixture = historyRecoveryFixture();
    const registered: RegisterRecoveredAncestorPayload[] = [];
    const bridge = historyActionBridge(fixture.sourceDocument, fixture.history, async (payload) => {
      registered.push(payload);
      return {
        ok: true,
        documentId: "recovered-token-dirty",
        formatId: "snapgene-dna",
        document: payload.document,
        history: payload.history,
        savedRevision: null,
        savedHistoryFingerprint: null,
        recovered: false,
        diagnostics: [],
      };
    });
    vi.stubGlobal("window", { slapgene: bridge });
    const store = new DocumentStore();
    await store.openDocument();
    insertAtStart(store, "GG");
    const workspace = workspaceOf(store);
    const dirtyDocument = workspace.document(DOCUMENT_ID);
    const dirtyHistory = workspace.history(DOCUMENT_ID);
    expect(dirtyDocument.revision).toBe(2);
    expect(dirtyHistory?.events).toHaveLength(3);
    expect(summaryOf(store)).toMatchObject({
      revision: 2,
      savedRevision: 1,
      dirty: true,
      historyEvents: 3,
    });
    const sourceDocumentBefore = JSON.stringify(dirtyDocument);
    const sourceHistoryBefore = JSON.stringify(dirtyHistory);

    const result = await store.recoverHistoryAncestor(DOCUMENT_ID, {
      eventId: fixture.rootEventId,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.message);
    expect(registered).toHaveLength(1);
    expect(registered[0]?.history.events).toHaveLength(1);
    expect(JSON.stringify(workspace.document(DOCUMENT_ID))).toBe(sourceDocumentBefore);
    expect(JSON.stringify(workspace.history(DOCUMENT_ID))).toBe(sourceHistoryBefore);
    expect(summaryOf(store)).toMatchObject({
      name: "History product",
      revision: 2,
      savedRevision: 1,
      dirty: true,
      historyEvents: 3,
    });
    const recoveredId = registered[0]!.document.documentId;
    expect(store.getSnapshot().activeDocumentId).toBe(recoveredId);
    expect(store.getSnapshot().documents).toHaveLength(2);
    expect(
      store.getSnapshot().documents.find((entry) => entry.documentId === recoveredId),
    ).toMatchObject({ savedRevision: null, dirty: true });
  });

  it("inspects event-time primer data rather than the live document and refuses without a tab", async () => {
    const fixture = historyRecoveryFixture();
    const register = vi.fn(async (payload: RegisterRecoveredAncestorPayload) => ({
      ok: true as const,
      documentId: "recovered-token",
      formatId: "snapgene-dna" as const,
      document: payload.document,
      history: payload.history,
      savedRevision: null,
      savedHistoryFingerprint: null,
      recovered: false,
      diagnostics: [],
    }));
    const bridge = historyActionBridge(fixture.sourceDocument, fixture.history, register);
    vi.stubGlobal("window", { slapgene: bridge });
    const store = new DocumentStore();
    await store.openDocument();
    const sourceBefore = JSON.stringify(workspaceOf(store).document(DOCUMENT_ID));

    expect(workspaceOf(store).document(DOCUMENT_ID).primers).toEqual([]);
    const inspection = store.inspectHistoryPrimer(DOCUMENT_ID, {
      eventId: fixture.rootEventId,
      primerId: "primer-fwd",
    });
    expect(inspection.ok).toBe(true);
    if (!inspection.ok) throw new Error(inspection.message);
    expect(inspection.primer).toEqual(fixture.rootPrimer);
    expect(inspection.document).toEqual(fixture.rootDocument);
    expect(inspection.eventId).toBe(fixture.rootEventId);
    expect(inspection.eventLabel).toBe("Initial");
    expect(
      store.inspectHistoryPrimer(DOCUMENT_ID, {
        eventId: fixture.rootEventId,
        primerId: "missing-primer",
      }),
    ).toMatchObject({ ok: false, code: "history.primer.not-recorded-at-event" });
    expect(JSON.stringify(workspaceOf(store).document(DOCUMENT_ID))).toBe(sourceBefore);

    const unknown = await store.recoverHistoryAncestor(DOCUMENT_ID, { eventId: "missing-event" });
    expect(unknown).toMatchObject({ ok: false, code: "history.recovery.unknown-event" });
    expect(register).not.toHaveBeenCalled();
    expect(store.getSnapshot().documents).toHaveLength(1);
    expect(store.getSnapshot().activeDocumentId).toBe(DOCUMENT_ID);
    expect(store.getSnapshot().message).toContain("does not exist");
    expect(workspaceOf(store).document(DOCUMENT_ID).residues).toBe(fixture.sourceDocument.residues);
  });

  it("carries the explicit output stateId through store recovery and primer inspection", async () => {
    const fixture = multiOutputHistoryFixture();
    const registered: RegisterRecoveredAncestorPayload[] = [];
    const bridge = historyActionBridge(fixture.sourceDocument, fixture.history, async (payload) => {
      registered.push(payload);
      return {
        ok: true,
        documentId: "recovered-token-multi",
        formatId: "snapgene-dna",
        document: payload.document,
        history: payload.history,
        savedRevision: null,
        savedHistoryFingerprint: null,
        recovered: false,
        diagnostics: [],
      };
    });
    vi.stubGlobal("window", { slapgene: bridge });
    const store = new DocumentStore();
    await store.openDocument();
    const workspace = workspaceOf(store);
    const sourceBefore = JSON.stringify(workspace.document(DOCUMENT_ID));
    const historyBefore = JSON.stringify(workspace.history(DOCUMENT_ID));

    expect(
      await store.recoverHistoryAncestor(DOCUMENT_ID, { eventId: fixture.multiEventId }),
    ).toMatchObject({ ok: false, code: "history.recovery.state-selection-required" });
    expect(
      store.inspectHistoryPrimer(DOCUMENT_ID, {
        eventId: fixture.multiEventId,
        primerId: fixture.sharedPrimer.id,
      }),
    ).toMatchObject({ ok: false, code: "history.primer.state-selection-required" });
    expect(
      await store.recoverHistoryAncestor(DOCUMENT_ID, {
        eventId: fixture.multiEventId,
        stateId: "state-stale",
      }),
    ).toMatchObject({ ok: false, code: "history.recovery.unknown-state" });
    expect(registered).toHaveLength(0);

    const recovered = await store.recoverHistoryAncestor(DOCUMENT_ID, {
      eventId: fixture.multiEventId,
      stateId: fixture.secondStateId,
    });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) throw new Error(recovered.message);
    expect(recovered.sourceStateId).toBe(fixture.secondStateId);
    expect(registered).toHaveLength(1);
    const payload = registered[0]!;
    expect(payload.document.documentId).not.toBe(DOCUMENT_ID);
    expect(payload.document.name).toBe("Duplicate output");
    expect(payload.document.residues).toBe(fixture.duplicateDocument.residues);
    expect(payload.document.primers).toEqual([fixture.sharedPrimer]);
    expect(payload.history.currentStateId).not.toBe(fixture.secondStateId);

    const firstPrimer = store.inspectHistoryPrimer(DOCUMENT_ID, {
      eventId: fixture.multiEventId,
      primerId: fixture.sharedPrimer.id,
      stateId: fixture.firstStateId,
    });
    const secondPrimer = store.inspectHistoryPrimer(DOCUMENT_ID, {
      eventId: fixture.multiEventId,
      primerId: fixture.sharedPrimer.id,
      stateId: fixture.secondStateId,
    });
    const distinctPrimer = store.inspectHistoryPrimer(DOCUMENT_ID, {
      eventId: fixture.multiEventId,
      primerId: "primer-distinct",
      stateId: fixture.distinctStateId,
    });
    expect(firstPrimer).toMatchObject({ ok: true, stateId: fixture.firstStateId });
    expect(secondPrimer).toMatchObject({ ok: true, stateId: fixture.secondStateId });
    expect(distinctPrimer).toMatchObject({ ok: true, stateId: fixture.distinctStateId });
    expect(
      store.inspectHistoryPrimer(DOCUMENT_ID, {
        eventId: fixture.multiEventId,
        primerId: "primer-distinct",
        stateId: fixture.firstStateId,
      }),
    ).toMatchObject({ ok: false, code: "history.primer.not-recorded-at-event" });

    expect(JSON.stringify(workspace.document(DOCUMENT_ID))).toBe(sourceBefore);
    expect(JSON.stringify(workspace.history(DOCUMENT_ID))).toBe(historyBefore);
    expect(workspace.isOpen(payload.document.documentId)).toBe(true);
  });
});
