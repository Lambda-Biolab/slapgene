import {
  createRootHistory,
  moleculeDocumentFromDraft,
  type HistoryGraph,
  type MoleculeDocument,
  type StableId,
  type Timestamp,
} from "@slapgene/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  DocumentOpenSuccess,
  DocumentRefusal,
  DocumentSavePayload,
  DocumentSaveResponse,
  DocumentSaveSuccess,
  SlapGeneBridge,
} from "../../src/shared/ipc";
import { historyFingerprint } from "../../src/shared/history-fingerprint";
import { DocumentStore } from "../../src/renderer/src/document-store";
import {
  describeSaveRefusal,
  sameSaveRefusal,
  type SaveRefusalExplanation,
} from "../../src/renderer/src/save-refusal";
import { SaveRefusalNotice } from "../../src/renderer/src/components/SaveRefusalNotice";

const DOCUMENT_ID = "doc-save-refusal";
const TOKEN = "token-save-refusal";
const TIMESTAMP = "2026-01-29T03:04:05.000Z";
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
    author: "refusal-test",
  };
}

function baseDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: DOCUMENT_ID,
    name: "Refusal plasmid",
    molecule: "dna",
    topology: "circular",
    residues: RESIDUES,
  });
}

function nativeHistoryRefusal(code: string, message: string, path = "$"): DocumentRefusal {
  return {
    ok: false,
    code: "save-failed",
    message: `The save was rejected and no bytes were written: ${message}`,
    diagnostics: [{ code, path, severity: "error", message }],
  };
}

function descriptor(
  formatId: DocumentOpenSuccess["formatId"],
  document: MoleculeDocument,
  history: HistoryGraph | null,
): DocumentOpenSuccess {
  return {
    ok: true,
    documentId: TOKEN,
    formatId,
    document,
    history,
    savedRevision: 0,
    savedHistoryFingerprint: null,
    recovered: false,
    diagnostics: [],
  };
}

function installWindow(
  opened: DocumentOpenSuccess | null,
  bridge: {
    readonly saveDocument?: ReturnType<typeof vi.fn>;
    readonly saveDocumentAs?: ReturnType<typeof vi.fn>;
    readonly autosaveDocument?: ReturnType<typeof vi.fn>;
  } = {},
): {
  readonly saveDocument: ReturnType<typeof vi.fn>;
  readonly saveDocumentAs: ReturnType<typeof vi.fn>;
  readonly autosaveDocument: ReturnType<typeof vi.fn>;
} {
  const saved = (payload: DocumentSavePayload): DocumentSaveSuccess => ({
    ok: true,
    documentId: payload.documentId,
    formatId: "snapgene-dna",
    revision: payload.document.revision,
    savedRevision: payload.document.revision,
    savedHistoryFingerprint: null,
    savedAt: TIMESTAMP,
    diagnostics: [],
  });
  const doubles = {
    inspectRecords: vi.fn(async () => opened),
    saveDocument:
      bridge.saveDocument ?? vi.fn(async (payload: DocumentSavePayload) => saved(payload)),
    saveDocumentAs:
      bridge.saveDocumentAs ?? vi.fn(async (payload: DocumentSavePayload) => saved(payload)),
    autosaveDocument:
      bridge.autosaveDocument ??
      vi.fn(async (payload: DocumentSavePayload) => ({
        ok: true as const,
        documentId: payload.documentId,
        journaled: true,
        revision: payload.document.revision,
        baseRevision: 0,
        reason: "journal-written" as const,
      })),
    closeDocument: vi.fn(async () => ({ ok: true as const })),
    listRecoveryEntries: vi.fn(async () => ({ ok: true as const, entries: [] })),
  };
  vi.stubGlobal("window", {
    slapgene: doubles as unknown as SlapGeneBridge,
    setTimeout: (handler: () => void, timeout?: number) => setTimeout(handler, timeout),
    clearTimeout: (id: number) => {
      clearTimeout(id);
    },
  });
  return doubles;
}

function workspaceOf(store: DocumentStore) {
  const workspace = store.currentWorkspace();
  if (workspace === null) throw new Error("workspace was not built");
  return workspace;
}

function summaryOf(store: DocumentStore) {
  return store.getSnapshot().documents.find((entry) => entry.documentId === DOCUMENT_ID);
}

function editResidues(store: DocumentStore, residues: string): void {
  const result = workspaceOf(store).submitOperation(DOCUMENT_ID, `${DOCUMENT_ID}::sequence`, {
    kind: "insert",
    at: { kind: "caret", start: 0, end: 0 },
    residues,
  });
  expect(result.status).toBe("accepted");
  store.refresh(true);
}

async function openStore(
  bridge: {
    readonly saveDocument?: ReturnType<typeof vi.fn>;
    readonly saveDocumentAs?: ReturnType<typeof vi.fn>;
    readonly autosaveDocument?: ReturnType<typeof vi.fn>;
  } = {},
  formatId: DocumentOpenSuccess["formatId"] = "snapgene-dna",
  history: HistoryGraph | null = null,
): Promise<{
  readonly store: DocumentStore;
  readonly doubles: ReturnType<typeof installWindow>;
}> {
  const document = baseDocument();
  const doubles = installWindow(descriptor(formatId, document, history), bridge);
  const store = new DocumentStore();
  await store.openDocument();
  return { store, doubles };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("native History save refusal explanation", () => {
  it("keeps stable reason details and preservation wording for each native diagnostic", () => {
    const cases = [
      {
        code: "codec.dna.history-write-unsupported",
        path: "$.metadata.snapgene.blockOrder",
        cause: "source-history",
        title: "Save refused to protect History",
      },
      {
        code: "repository.history-v2-unsupported",
        path: "$.history",
        cause: "source-history-v2",
        title: "Save refused because native .dna History writing is disabled",
      },
      {
        code: "repository.history-target-unsupported",
        path: "$",
        cause: "existing-target-history",
        title: "Save refused to protect the destination's History",
      },
    ] as const;

    for (const entry of cases) {
      const message = `specific reason for ${entry.code}`;
      const explanation = describeSaveRefusal(
        {
          ok: false,
          code: "save-failed",
          message: message,
          diagnostics: [{ code: entry.code, path: entry.path, severity: "error", message }],
        },
        DOCUMENT_ID,
      );
      expect(explanation).toMatchObject({
        documentId: DOCUMENT_ID,
        cause: entry.cause,
        title: entry.title,
        diagnosticCode: entry.code,
        diagnosticPath: entry.path,
        detail: message,
      });
      expect(explanation?.summary).toContain("did not write any bytes");
      expect(explanation?.preservation).toContain("undo/redo history");
      expect(explanation?.preservation).toContain("recovery journal");
    }
  });

  it("maps primer-binding-too-short to a compatible-copy explanation that protects the original", () => {
    const message =
      'Primer "short 11" (primer:short-11) has a generated minimal unsimplified BindingSite with 11 annealed nt; SnapGene 8.2.2 erases such sites of 11 nt or less on load and compatibility cannot be established, so the save is refused to avoid reference erasure';
    const explanation = describeSaveRefusal(
      nativeHistoryRefusal("codec.dna.primer-binding-too-short", message, "$.primers[0]"),
      DOCUMENT_ID,
    );
    expect(explanation).toMatchObject({
      documentId: DOCUMENT_ID,
      cause: "source-primer-compatibility",
      title: "Save refused to protect primer binding-site compatibility",
      diagnosticCode: "codec.dna.primer-binding-too-short",
      diagnosticPath: "$.primers[0]",
      detail: message,
    });
    expect(explanation?.summary).toContain("did not write any bytes");
    expect(explanation?.preservation).toContain("undo/redo history");
    expect(explanation?.preservation).toContain("recovery journal");
    expect(explanation?.preservation).toContain("original file");
    expect(explanation?.preservation).toContain("unchanged");
    expect(explanation?.preservation).toContain("Save As an .sdna project");
    expect(explanation?.preservation).toContain("primer and binding site");
  });

  it("maps stable native preservation codes to structured causes while preserving legacy codes", () => {
    const cases = [
      {
        code: "native.history.legacy-opaque",
        path: "$.metadata.historyNativePreservation.nativeHistory.status",
        cause: "source-native-history",
        title: "Save refused because this native History cannot be written",
      },
      {
        code: "native.source.stale",
        path: "$.metadata.historyNativePreservation",
        cause: "source-preservation-context",
        title: "Save refused because native preservation could not be verified",
      },
      {
        code: "native.source.imported-mismatch",
        path: "$.metadata.historyNativePreservation",
        cause: "source-preservation-context",
        title: "Save refused because native preservation could not be verified",
      },
      {
        code: "native.plan.stale-context",
        path: "$.context",
        cause: "source-preservation-context",
        title: "Save refused because native preservation could not be verified",
      },
      {
        code: "native.plan.missing-source",
        path: "$.context",
        cause: "source-preservation-context",
        title: "Save refused because native preservation could not be verified",
      },
      {
        code: "native-preservation.metadata-invalid",
        path: "$.metadata.historyNativePreservation",
        cause: "source-preservation-context",
        title: "Save refused because native preservation could not be verified",
      },
    ] as const;

    for (const entry of cases) {
      const message = `specific reason for ${entry.code}`;
      const explanation = describeSaveRefusal(
        {
          ok: false,
          code: "save-failed",
          message,
          diagnostics: [{ code: entry.code, path: entry.path, severity: "error", message }],
        },
        DOCUMENT_ID,
      );
      expect(explanation).toMatchObject({
        documentId: DOCUMENT_ID,
        cause: entry.cause,
        title: entry.title,
        diagnosticCode: entry.code,
        diagnosticPath: entry.path,
        detail: message,
      });
      expect(explanation?.summary).toContain("did not write any bytes");
      expect(explanation?.preservation).toContain("undo/redo history");
      expect(explanation?.preservation).toContain("recovery journal");
      expect(explanation?.preservation).toContain("unchanged");
      expect(explanation?.preservation).toContain("Save As an .sdna project");
    }
  });

  it("leaves ordinary save refusals and malformed diagnostics on the existing path", () => {
    expect(
      describeSaveRefusal(
        {
          ok: false,
          code: "save-failed",
          message: "The target changed",
          diagnostics: [
            { code: "write.target-changed", path: "$", severity: "error", message: "changed" },
          ],
        },
        DOCUMENT_ID,
      ),
    ).toBeNull();
    expect(
      describeSaveRefusal(
        { ok: false, code: "save-failed", message: "No diagnostics" } as unknown as DocumentRefusal,
        DOCUMENT_ID,
      ),
    ).toBeNull();
  });

  it("compares refusal explanations by their stable identity and text", () => {
    const response = nativeHistoryRefusal(
      "repository.history-target-unsupported",
      "The existing target retains History",
    );
    const first = describeSaveRefusal(response, DOCUMENT_ID);
    const second = describeSaveRefusal(response, DOCUMENT_ID);
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(sameSaveRefusal(first, second)).toBe(true);
    expect(sameSaveRefusal(first, null)).toBe(false);
    expect(sameSaveRefusal(undefined, null)).toBe(true);
    expect(sameSaveRefusal(null, null)).toBe(true);
    if (first !== null) {
      const changed: SaveRefusalExplanation = { ...first, detail: "Different detail" };
      expect(sameSaveRefusal(first, changed)).toBe(false);
    }
  });
});

describe("SaveRefusalNotice accessibility", () => {
  it("renders one assertive labelled alert with a focusable heading and reason details", () => {
    const explanation = describeSaveRefusal(
      nativeHistoryRefusal(
        "codec.dna.history-write-unsupported",
        "The document retains a 0x0B history packet",
        "$.metadata.snapgene.blockOrder",
      ),
      DOCUMENT_ID,
    );
    expect(explanation).not.toBeNull();
    if (explanation === null) return;

    const markup = renderToStaticMarkup(
      createElement(SaveRefusalNotice, { explanation, onDismiss: () => undefined }),
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('aria-live="assertive"');
    expect(markup).toContain('aria-atomic="true"');
    expect(markup).toContain('aria-labelledby="save-refusal-title"');
    expect(markup).toContain(
      'aria-describedby="save-refusal-summary save-refusal-detail save-refusal-preservation"',
    );
    expect(markup).toContain('data-reason="source-history"');
    expect(markup).toContain('data-diagnostic-code="codec.dna.history-write-unsupported"');
    expect(markup).toMatch(/<h2[^>]*id="save-refusal-title"[^>]*tabindex="-1"/u);
    expect(markup).toContain("Save refused to protect History");
    expect(markup).toContain("The document retains a 0x0B history packet");
    expect(markup).toContain("undo/redo history");
    expect(markup).toContain("codec.dna.history-write-unsupported");
    expect(markup).toContain("$.metadata.snapgene.blockOrder");
    expect(markup).toContain('data-testid="save-refusal-dismiss"');
    expect(markup).toContain("Dismiss");
  });
});

describe("SaveRefusalNotice primer compatibility alert", () => {
  it("renders accessible alert markup with the primer refusal and compatible-copy guidance", () => {
    const explanation = describeSaveRefusal(
      nativeHistoryRefusal(
        "codec.dna.primer-binding-too-short",
        'Primer "short 7" (primer:short-7) has a generated minimal unsimplified BindingSite with 7 annealed nt',
        "$.primers[0]",
      ),
      DOCUMENT_ID,
    );
    expect(explanation).not.toBeNull();
    if (explanation === null) return;

    const markup = renderToStaticMarkup(
      createElement(SaveRefusalNotice, { explanation, onDismiss: () => undefined }),
    );
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('aria-live="assertive"');
    expect(markup).toContain('aria-atomic="true"');
    expect(markup).toContain('aria-labelledby="save-refusal-title"');
    expect(markup).toContain(
      'aria-describedby="save-refusal-summary save-refusal-detail save-refusal-preservation"',
    );
    expect(markup).toContain('data-reason="source-primer-compatibility"');
    expect(markup).toContain('data-diagnostic-code="codec.dna.primer-binding-too-short"');
    expect(markup).toMatch(/<h2[^>]*id="save-refusal-title"[^>]*tabindex="-1"/u);
    expect(markup).toContain("Save refused to protect primer binding-site compatibility");
    expect(markup).toContain("7 annealed nt");
    expect(markup).toContain("original file");
    expect(markup).toContain("unchanged");
    expect(markup).toContain("Save As an .sdna project");
    expect(markup).toContain("primer and binding site");
    expect(markup).toContain("$.primers[0]");
    expect(markup).toContain('data-testid="save-refusal-dismiss"');
  });
});

describe("DocumentStore save refusal protection", () => {
  it("keeps dirty state, undo/redo, History and the recovery journal while explaining a native refusal", async () => {
    vi.useFakeTimers();
    const document = baseDocument();
    const history = createRootHistory(document, historyClock());
    const refusal = nativeHistoryRefusal(
      "repository.history-v2-unsupported",
      "SnapGene .dna saving does not yet support History schema v2",
      "$.history",
    );
    const saveDocument = vi.fn(async (): Promise<DocumentSaveResponse> => refusal);
    const saveDocumentAs = vi.fn(async (): Promise<DocumentSaveResponse> => refusal);
    const { store, doubles } = await openStore(
      { saveDocument, saveDocumentAs },
      "snapgene-dna",
      history,
    );

    editResidues(store, "GG");
    editResidues(store, "TT");
    const beforeEdit = summaryOf(store);
    const beforeHistory = workspaceOf(store).history(DOCUMENT_ID);
    expect(beforeEdit).toMatchObject({ revision: 2, savedRevision: 0, dirty: true });
    expect(workspaceOf(store).session(DOCUMENT_ID).canUndo()).toBe(true);

    await store.save();

    expect(saveDocument).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().message).toBe(refusal.message);
    expect(store.getSnapshot().saveRefusal).toMatchObject({
      documentId: DOCUMENT_ID,
      cause: "source-history-v2",
      diagnosticCode: "repository.history-v2-unsupported",
    });
    expect(summaryOf(store)).toMatchObject({ revision: 2, savedRevision: 0, dirty: true });
    expect(workspaceOf(store).history(DOCUMENT_ID)).toEqual(beforeHistory);
    expect(workspaceOf(store).session(DOCUMENT_ID).canUndo()).toBe(true);
    expect(workspaceOf(store).session(DOCUMENT_ID).canRedo()).toBe(false);

    // Undo/redo remain live editing operations after the refusal.
    store.undo();
    expect(workspaceOf(store).document(DOCUMENT_ID).residues).toBe(`GG${RESIDUES}`);
    expect(store.getSnapshot().saveRefusal).not.toBeNull();
    store.redo();
    expect(workspaceOf(store).document(DOCUMENT_ID).residues).toBe(`TTGG${RESIDUES}`);

    // The refusal does not clear the pending recovery journal path.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(doubles.autosaveDocument).toHaveBeenCalled();
    const journalPayload = doubles.autosaveDocument.mock.calls.at(-1)?.[0] as DocumentSavePayload;
    expect(journalPayload.document.revision).toBe(
      workspaceOf(store).document(DOCUMENT_ID).revision,
    );
    expect(journalPayload.history).toEqual(workspaceOf(store).history(DOCUMENT_ID));

    store.dismissSaveRefusal();
    expect(store.getSnapshot().saveRefusal).toBeNull();
    expect(summaryOf(store)).toMatchObject({ dirty: true });

    // A later Save As to a project clears the refusal and marks the copy saved.
    const currentDocument = workspaceOf(store).document(DOCUMENT_ID);
    const currentHistory = workspaceOf(store).history(DOCUMENT_ID);
    saveDocumentAs.mockResolvedValueOnce({
      ok: true,
      documentId: TOKEN,
      formatId: "opengene-project",
      revision: currentDocument.revision,
      savedRevision: currentDocument.revision,
      savedHistoryFingerprint: historyFingerprint(currentHistory),
      savedAt: TIMESTAMP,
      diagnostics: [],
    });
    await store.saveAs();
    expect(store.getSnapshot().saveRefusal).toBeNull();
    expect(summaryOf(store)).toMatchObject({
      formatId: "opengene-project",
      savedRevision: currentDocument.revision,
      dirty: false,
    });
  });

  it("does not create a History refusal notice for a non-History save refusal", async () => {
    const saveDocument = vi.fn(async () => ({
      ok: false as const,
      code: "save-failed" as const,
      message: "The target changed on disk",
      diagnostics: [
        {
          code: "write.target-changed",
          path: "$",
          severity: "error" as const,
          message: "The target changed on disk",
        },
      ],
    }));
    const { store } = await openStore({ saveDocument });
    editResidues(store, "GG");

    await store.save();

    expect(store.getSnapshot().message).toBe("The target changed on disk");
    expect(store.getSnapshot().saveRefusal ?? null).toBeNull();
    expect(summaryOf(store)).toMatchObject({ revision: 1, savedRevision: 0, dirty: true });
  });

  it("explains a repository primer refusal while keeping dirty state, undo/redo and recovery journal", async () => {
    vi.useFakeTimers();
    const refusal = nativeHistoryRefusal(
      "codec.dna.primer-binding-too-short",
      'Primer "short 11" has a generated minimal unsimplified BindingSite with 11 annealed nt',
      "$.primers[0]",
    );
    const saveDocument = vi.fn(async (): Promise<DocumentSaveResponse> => refusal);
    const saveDocumentAs = vi.fn(async (): Promise<DocumentSaveResponse> => refusal);
    const { store, doubles } = await openStore({ saveDocument, saveDocumentAs });

    editResidues(store, "GG");
    editResidues(store, "TT");
    const beforeHistory = workspaceOf(store).history(DOCUMENT_ID);
    expect(summaryOf(store)).toMatchObject({ revision: 2, savedRevision: 0, dirty: true });

    await store.save();

    expect(saveDocument).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().message).toBe(refusal.message);
    expect(store.getSnapshot().saveRefusal).toMatchObject({
      documentId: DOCUMENT_ID,
      cause: "source-primer-compatibility",
      diagnosticCode: "codec.dna.primer-binding-too-short",
      diagnosticPath: "$.primers[0]",
    });
    expect(summaryOf(store)).toMatchObject({ revision: 2, savedRevision: 0, dirty: true });
    expect(workspaceOf(store).history(DOCUMENT_ID)).toEqual(beforeHistory);
    expect(workspaceOf(store).session(DOCUMENT_ID).canUndo()).toBe(true);
    store.undo();
    expect(workspaceOf(store).document(DOCUMENT_ID).residues).toBe(`GG${RESIDUES}`);
    store.redo();
    expect(workspaceOf(store).document(DOCUMENT_ID).residues).toBe(`TTGG${RESIDUES}`);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(doubles.autosaveDocument).toHaveBeenCalled();
    const journalPayload = doubles.autosaveDocument.mock.calls.at(-1)?.[0] as DocumentSavePayload;
    expect(journalPayload.document.revision).toBe(
      workspaceOf(store).document(DOCUMENT_ID).revision,
    );

    const currentDocument = workspaceOf(store).document(DOCUMENT_ID);
    const currentHistory = workspaceOf(store).history(DOCUMENT_ID);
    saveDocumentAs.mockResolvedValueOnce({
      ok: true,
      documentId: TOKEN,
      formatId: "opengene-project",
      revision: currentDocument.revision,
      savedRevision: currentDocument.revision,
      savedHistoryFingerprint: historyFingerprint(currentHistory),
      savedAt: TIMESTAMP,
      diagnostics: [],
    });
    await store.saveAs();
    expect(store.getSnapshot().saveRefusal).toBeNull();
    expect(summaryOf(store)).toMatchObject({
      formatId: "opengene-project",
      savedRevision: currentDocument.revision,
      dirty: false,
    });
  });
});
