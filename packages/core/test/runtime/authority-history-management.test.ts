import { describe, expect, it } from "vitest";

import {
  computeDirtyState,
  DocumentAuthority,
  parseAuthorityCheckpoint,
  restoreAuthorityCheckpoint,
  validateHistoryGraph,
  type DocumentOperation,
  type HistoryEvent,
  type HistoryGraph,
  type HistoryState,
  type MoleculeDocument,
  type SavePoint,
  type ValidationResult,
} from "../../src/index.js";
import { stableJson } from "../../src/runtime/stable-json.js";
import { array, at, cloneJson, expectIssue, expectValid, record } from "../helpers.js";
import {
  commandFor,
  createAuthority,
  expectAccepted,
  makeDocument,
  sameContent,
  seed,
  testOptions,
} from "./helpers.js";

const FINGERPRINT_A = "a".repeat(64);
const FINGERPRINT_B = "b".repeat(64);

function caret(position: number): { kind: "caret"; start: number; end: number } {
  return { kind: "caret", start: position, end: position };
}

function command(
  document: MoleculeDocument,
  operation: Record<string, unknown>,
  overrides: Parameters<typeof commandFor>[2] = {},
): Record<string, unknown> {
  return commandFor(document, operation as unknown as DocumentOperation, overrides);
}

function insertAtEnd(authority: DocumentAuthority, documentId: string, residues: string) {
  const document = authority.getDocument(documentId);
  if (document === null) throw new Error("Expected document");
  return expectAccepted(
    authority.execute(
      command(
        document,
        { kind: "insert", at: caret(document.residues.length), residues },
        { transactionId: `tx-insert-${document.revision}-${residues}` },
      ),
    ),
  );
}

function requireDocument(authority: DocumentAuthority, documentId: string): MoleculeDocument {
  const document = authority.getDocument(documentId);
  if (document === null) throw new Error("Expected document");
  return document;
}

function requireHistory(authority: DocumentAuthority, documentId: string): HistoryGraph {
  const history = authority.getHistory(documentId);
  if (history === null) throw new Error("Expected History");
  return history;
}

function requireAvailableSnapshotState(
  history: HistoryGraph,
  stateId: string,
): Extract<HistoryState, { readonly kind: "snapshot"; readonly availability: "available" }> {
  const state = history.states.find((entry) => entry.stateId === stateId);
  if (state?.kind !== "snapshot" || state.availability !== "available") {
    throw new Error(`Available snapshot state ${stateId} is missing`);
  }
  return state;
}

function expectManagementAccepted(
  result: ValidationResult<HistoryGraph | null>,
): HistoryGraph | null {
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(
      `Expected accepted History management, got: ${result.diagnostics
        .map((entry) => `${entry.code}: ${entry.message}`)
        .join(" | ")}`,
    );
  }
  return result.value;
}

function expectManagementRefused(
  result: ValidationResult<HistoryGraph | null>,
  code: string,
): void {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error(`Expected refusal ${code}`);
  expectIssue(result.diagnostics, code);
}

function threeEditAuthority(): {
  readonly document: MoleculeDocument;
  readonly authority: DocumentAuthority;
  readonly edits: readonly ReturnType<typeof insertAtEnd>[];
} {
  const document = makeDocument({ residues: "ACGT" });
  const authority = createAuthority([seed(document)]);
  const edit1 = insertAtEnd(authority, document.documentId, "A");
  const edit2 = insertAtEnd(authority, document.documentId, "C");
  const edit3 = insertAtEnd(authority, document.documentId, "G");
  return { document, authority, edits: [edit1, edit2, edit3] };
}

function eventById(history: HistoryGraph, eventId: string): HistoryEvent {
  const event = history.events.find((candidate) => candidate.id === eventId);
  if (event === undefined) throw new Error(`Missing event ${eventId}`);
  return event;
}

describe("authority: History management trim and erase", () => {
  it("trims without changing biological revision, current snapshot or molecular undo", () => {
    const { document, authority, edits } = threeEditAuthority();
    const documentId = document.documentId;
    const beforeDocument = requireDocument(authority, documentId);
    const beforeHistory = requireHistory(authority, documentId);
    const appliedBefore = authority.toCheckpoint().appliedTransactionIds;
    const edit3 = at(edits, 2);

    const trimmed = expectManagementAccepted(authority.trimHistoryByDepth(documentId, 1));
    if (trimmed === null) throw new Error("Expected trimmed graph");
    expect(validateHistoryGraph(trimmed)).toEqual([]);
    expect(eventById(trimmed, edit3.historyEventId ?? "missing").operation.execution).toEqual({
      kind: "mutation",
      operation: { kind: "insert", at: caret(6), residues: "G" },
    });
    expect(trimmed.events).toHaveLength(2);
    const boundary = trimmed.events.find((event) => event.parents.length === 0);
    if (boundary === undefined) throw new Error("Expected root boundary");
    expect(boundary.operation.execution).toEqual({ kind: "root" });
    expect(boundary.inputs).toEqual([]);
    expect(boundary.outputStateIds).toHaveLength(1);

    const afterDocument = requireDocument(authority, documentId);
    expect(afterDocument).toBe(beforeDocument);
    expect(sameContent(afterDocument, beforeDocument)).toBe(true);
    expect(afterDocument.revision).toBe(3);
    expect(requireHistory(authority, documentId)).toBe(trimmed);
    expect(authority.toCheckpoint().appliedTransactionIds).toEqual(appliedBefore);
    expect(authority.canUndo(documentId)).toBe(true);
    expect(authority.canRedo(documentId)).toBe(false);
    expect(authority.canUndoHistoryManagement(documentId)).toBe(true);
    expect(authority.canRedoHistoryManagement(documentId)).toBe(false);

    const undone = expectManagementAccepted(authority.undoHistoryManagement(documentId));
    expect(stableJson(undone)).toBe(stableJson(beforeHistory));
    expect(requireDocument(authority, documentId)).toBe(beforeDocument);
    expect(authority.canUndoHistoryManagement(documentId)).toBe(false);
    expect(authority.canRedoHistoryManagement(documentId)).toBe(true);
    expect(authority.canUndo(documentId)).toBe(true);

    const redone = expectManagementAccepted(authority.redoHistoryManagement(documentId));
    expect(stableJson(redone)).toBe(stableJson(trimmed));
    expect(requireDocument(authority, documentId)).toBe(beforeDocument);
    expect(authority.canUndoHistoryManagement(documentId)).toBe(true);
    expect(authority.canRedoHistoryManagement(documentId)).toBe(false);
  });

  it("erases a selected event and exclusive ancestors while preserving the current snapshot", () => {
    const { document, authority, edits } = threeEditAuthority();
    const documentId = document.documentId;
    const beforeDocument = requireDocument(authority, documentId);
    const beforeHistory = requireHistory(authority, documentId);
    const edit1 = at(edits, 0);
    const edit3 = at(edits, 2);

    const erased = expectManagementAccepted(
      authority.eraseHistoryEventAndAncestors(documentId, edit1.historyEventId ?? "missing"),
    );
    if (erased === null) throw new Error("Expected retained graph");
    expect(validateHistoryGraph(erased)).toEqual([]);
    expect(erased.events).toHaveLength(2);
    expect(eventById(erased, edit3.historyEventId ?? "missing").parents).toEqual([
      at(erased.events, 0).id,
    ]);
    expect(at(erased.events, 0).operation.execution).toEqual({ kind: "root" });
    expect(at(erased.events, 0).inputs).toEqual([]);
    expect(requireDocument(authority, documentId)).toBe(beforeDocument);
    expect(beforeDocument.revision).toBe(3);
    expect(authority.canUndoHistoryManagement(documentId)).toBe(true);

    const restored = expectManagementAccepted(authority.undoHistoryManagement(documentId));
    expect(stableJson(restored)).toBe(stableJson(beforeHistory));
    expect(authority.canRedoHistoryManagement(documentId)).toBe(true);
  });

  it("refuses invalid trim and erase without changing document, graph or either stack", () => {
    const { document, authority, edits } = threeEditAuthority();
    const documentId = document.documentId;
    expectManagementAccepted(authority.trimHistoryByDepth(documentId, 1));
    const checkpointBefore = stableJson(authority.toCheckpoint());
    const documentBefore = requireDocument(authority, documentId);
    const historyBefore = requireHistory(authority, documentId);
    const currentEventId = at(edits, 2).historyEventId ?? "missing";

    expectManagementRefused(
      authority.trimHistoryByDepth(documentId, -1),
      "history-retention.invalid-depth",
    );
    expectManagementRefused(
      authority.eraseHistoryEventAndAncestors(documentId, "event-missing"),
      "history-retention.unknown-event",
    );
    expectManagementRefused(
      authority.eraseHistoryEventAndAncestors(documentId, currentEventId),
      "history-retention.current-state-removal",
    );
    expectManagementRefused(
      authority.trimHistoryByDepth("doc-missing", 0),
      "authority.unknown-document",
    );
    expect(() => authority.trimHistoryByDepth("bad id", 0)).toThrow(TypeError);

    expect(requireDocument(authority, documentId)).toBe(documentBefore);
    expect(requireHistory(authority, documentId)).toBe(historyBefore);
    expect(stableJson(authority.toCheckpoint())).toBe(checkpointBefore);
    expect(authority.canUndoHistoryManagement(documentId)).toBe(true);
    expect(authority.canRedoHistoryManagement(documentId)).toBe(false);
    expect(authority.canUndo(documentId)).toBe(true);
    expect(authority.canRedo(documentId)).toBe(false);

    expectManagementRefused(
      authority.redoHistoryManagement(documentId),
      "authority.history-management-redo-empty",
    );
    expect(stableJson(authority.toCheckpoint())).toBe(checkpointBefore);
  });

  it("clears the management stacks on accepted biological mutation, undo and redo", () => {
    const { document, authority } = threeEditAuthority();
    const documentId = document.documentId;

    expectManagementAccepted(authority.trimHistoryByDepth(documentId, 1));
    expect(authority.canUndoHistoryManagement(documentId)).toBe(true);
    const mutated = insertAtEnd(authority, documentId, "T");
    expect(mutated.revision).toBe(4);
    expect(authority.canUndoHistoryManagement(documentId)).toBe(false);
    expect(authority.canRedoHistoryManagement(documentId)).toBe(false);
    expectManagementRefused(
      authority.undoHistoryManagement(documentId),
      "authority.history-management-undo-empty",
    );
    const checkpoint = authority.toCheckpoint();
    expect(at(checkpoint.documents, 0).managementUndo).toEqual([]);
    expect(at(checkpoint.documents, 0).managementRedo).toEqual([]);

    expectManagementAccepted(authority.trimHistoryByDepth(documentId, 0));
    expect(authority.canUndoHistoryManagement(documentId)).toBe(true);
    expectAccepted(authority.undo(documentId));
    expect(authority.canUndoHistoryManagement(documentId)).toBe(false);
    expect(authority.canRedoHistoryManagement(documentId)).toBe(false);
    expect(authority.canRedo(documentId)).toBe(true);

    expectManagementAccepted(authority.eraseHistory(documentId));
    expect(authority.canUndoHistoryManagement(documentId)).toBe(true);
    expectAccepted(authority.redo(documentId));
    expect(authority.canUndoHistoryManagement(documentId)).toBe(false);
    expect(authority.canRedoHistoryManagement(documentId)).toBe(false);
  });
});

describe("authority: erased History and fresh roots", () => {
  it("stores null for erased History, allows management undo/redo, and seeds a new root on a real edit", () => {
    const document = makeDocument({ residues: "ACGT" });
    const documentId = document.documentId;
    const authority = createAuthority([seed(document)]);
    insertAtEnd(authority, documentId, "A");
    const beforeEraseDocument = requireDocument(authority, documentId);
    const beforeEraseHistory = requireHistory(authority, documentId);

    const erased = expectManagementAccepted(authority.eraseHistory(documentId));
    expect(erased).toBeNull();
    const afterEraseDocument = requireDocument(authority, documentId);
    expect(afterEraseDocument).toBe(beforeEraseDocument);
    expect(afterEraseDocument.revision).toBe(1);
    expect(authority.getHistory(documentId)).toBeNull();
    expect(authority.canUndoHistoryManagement(documentId)).toBe(true);
    expect(authority.canUndo(documentId)).toBe(true);
    expectManagementRefused(authority.eraseHistory(documentId), "authority.history-unavailable");
    expectManagementRefused(
      authority.trimHistoryByDepth(documentId, 0),
      "authority.history-unavailable",
    );

    const restored = expectManagementAccepted(authority.undoHistoryManagement(documentId));
    expect(stableJson(restored)).toBe(stableJson(beforeEraseHistory));
    expectManagementAccepted(authority.redoHistoryManagement(documentId));
    expect(authority.getHistory(documentId)).toBeNull();

    const mutated = insertAtEnd(authority, documentId, "C");
    expect(mutated.revision).toBe(2);
    const history = requireHistory(authority, documentId);
    expect(validateHistoryGraph(history)).toEqual([]);
    expect(history.events).toHaveLength(2);
    const rootEvent = at(history.events, 0);
    const mutationEvent = at(history.events, 1);
    expect(rootEvent.operation.execution).toEqual({ kind: "root" });
    expect(rootEvent.inputs).toEqual([]);
    expect(rootEvent.revision).toBe(1);
    expect(rootEvent.outputStateIds).toHaveLength(1);
    const rootState = requireAvailableSnapshotState(history, at(rootEvent.outputStateIds, 0));
    expect(rootState.document).toEqual(beforeEraseDocument);
    expect(mutationEvent.parents).toEqual([rootEvent.id]);
    expect(mutationEvent.operation).toMatchObject({
      execution: {
        kind: "mutation",
        operation: { kind: "insert", at: caret(5), residues: "C" },
      },
    });
    expect(mutationEvent.revision).toBe(2);
    expect(history.currentEventId).toBe(mutationEvent.id);
    expect(authority.canUndoHistoryManagement(documentId)).toBe(false);
    expect(authority.canRedoHistoryManagement(documentId)).toBe(false);
  });

  it("preserves an explicitly null seeded History instead of inventing a root", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([{ document, history: null }]);

    expect(authority.getHistory(document.documentId)).toBeNull();
    expect(sameContent(requireDocument(authority, document.documentId), document)).toBe(true);
    expect(authority.canUndoHistoryManagement(document.documentId)).toBe(false);
    expect(authority.toCheckpoint().documents[0]?.history).toBeNull();

    const mutated = insertAtEnd(authority, document.documentId, "A");
    expect(mutated.revision).toBe(1);
    const history = requireHistory(authority, document.documentId);
    expect(validateHistoryGraph(history)).toEqual([]);
    expect(history.events).toHaveLength(2);
    expect(at(history.events, 0).operation.execution).toEqual({ kind: "root" });
    expect(at(history.events, 1).operation.execution.kind).toBe("mutation");
  });
});

describe("authority: History-management checkpoints and dirty state", () => {
  it("round-trips schema version 3 with nullable History and management stacks", () => {
    const { document, authority } = threeEditAuthority();
    const documentId = document.documentId;
    const fullHistory = requireHistory(authority, documentId);
    expectManagementAccepted(authority.trimHistoryByDepth(documentId, 1));
    expectManagementAccepted(authority.eraseHistory(documentId));

    const checkpoint = authority.toCheckpoint();
    expect(checkpoint.schemaVersion).toBe(3);
    const text = JSON.stringify(checkpoint);
    const parsed = expectValid(parseAuthorityCheckpoint(JSON.parse(text) as unknown));
    expect(parsed.schemaVersion).toBe(3);
    expect(at(parsed.documents, 0).history).toBeNull();
    expect(at(parsed.documents, 0).managementUndo).toHaveLength(2);

    const restored = expectValid(
      restoreAuthorityCheckpoint(JSON.parse(text) as unknown, testOptions()),
    );
    expect(restored.getHistory(documentId)).toBeNull();
    expect(restored.canUndoHistoryManagement(documentId)).toBe(true);
    const restoredTrimmed = expectManagementAccepted(restored.undoHistoryManagement(documentId));
    if (restoredTrimmed === null) throw new Error("Expected trimmed graph");
    expect(validateHistoryGraph(restoredTrimmed)).toEqual([]);
    expect(restoredTrimmed.events).toHaveLength(2);
    const original = expectManagementAccepted(restored.undoHistoryManagement(documentId));
    expect(stableJson(original)).toBe(stableJson(fullHistory));
    expect(restored.canRedoHistoryManagement(documentId)).toBe(true);
    const backToTrimmed = expectManagementAccepted(restored.redoHistoryManagement(documentId));
    expect(stableJson(backToTrimmed)).toBe(stableJson(restoredTrimmed));
    const backToNull = expectManagementAccepted(restored.redoHistoryManagement(documentId));
    expect(backToNull).toBeNull();
    expect(restored.getHistory(documentId)).toBeNull();
  });

  it("rejects stale management revision binding and corrupted management History entries", () => {
    const { document, authority } = threeEditAuthority();
    const documentId = document.documentId;
    expectManagementAccepted(authority.trimHistoryByDepth(documentId, 1));

    const stale = cloneJson(authority.toCheckpoint()) as unknown as Record<string, unknown>;
    const staleDocumentEntry = record(at(array(stale["documents"]), 0));
    const staleEntry = record(at(array(staleDocumentEntry["managementUndo"]), 0));
    staleEntry["revision"] = 2;
    const staleParsed = parseAuthorityCheckpoint(stale);
    expect(staleParsed.ok).toBe(false);
    if (!staleParsed.ok) {
      expectIssue(staleParsed.diagnostics, "authority.checkpoint-management-revision");
    }

    const historyCorrupt = cloneJson(authority.toCheckpoint()) as unknown as Record<
      string,
      unknown
    >;
    const corruptEntry = record(at(array(historyCorrupt["documents"]), 0));
    const managementHistory = record(
      record(at(array(corruptEntry["managementUndo"]), 0))["history"],
    );
    managementHistory["documentId"] = "doc-other";
    const corruptParsed = parseAuthorityCheckpoint(historyCorrupt);
    expect(corruptParsed.ok).toBe(false);
    if (!corruptParsed.ok) {
      expectIssue(corruptParsed.diagnostics, "authority.checkpoint-history-document");
    }

    const snapshotMismatch = cloneJson(authority.toCheckpoint()) as unknown as Record<
      string,
      unknown
    >;
    const mismatchEntry = record(at(array(snapshotMismatch["documents"]), 0));
    const mismatchHistory = record(
      record(at(array(mismatchEntry["managementUndo"]), 0))["history"],
    );
    const states = array(mismatchHistory["states"]);
    const currentStateId = mismatchHistory["currentStateId"];
    const currentStateRecord = states
      .map((state) => record(state))
      .find((state) => state["stateId"] === currentStateId);
    if (currentStateRecord === undefined) throw new Error("Expected current state");
    record(currentStateRecord["document"])["name"] = "different";
    const mismatchParsed = parseAuthorityCheckpoint(snapshotMismatch);
    expect(mismatchParsed.ok).toBe(false);
    if (!mismatchParsed.ok) {
      expectIssue(mismatchParsed.diagnostics, "authority.checkpoint-current-mismatch");
    }
  });

  it("includes the current History fingerprint in dirty comparison across management undo and redo", () => {
    const { document, authority } = threeEditAuthority();
    const documentId = document.documentId;
    const currentDocument = requireDocument(authority, documentId);
    const savePoint: SavePoint = {
      documentId,
      revision: currentDocument.revision,
      historyFingerprint: FINGERPRINT_A,
      savedAt: "2026-02-01T00:00:00Z",
      formatId: "json",
    };
    expect(computeDirtyState(currentDocument, savePoint, FINGERPRINT_A)).toMatchObject({
      dirty: false,
      reason: "clean",
    });

    expectManagementAccepted(authority.trimHistoryByDepth(documentId, 1));
    const trimmedDocument = requireDocument(authority, documentId);
    expect(computeDirtyState(trimmedDocument, savePoint, FINGERPRINT_B)).toMatchObject({
      dirty: true,
      revision: trimmedDocument.revision,
      savedRevision: currentDocument.revision,
      historyFingerprint: FINGERPRINT_B,
      savedHistoryFingerprint: FINGERPRINT_A,
      reason: "history-changed",
    });

    expectManagementAccepted(authority.undoHistoryManagement(documentId));
    expect(computeDirtyState(trimmedDocument, savePoint, FINGERPRINT_A)).toMatchObject({
      dirty: false,
      reason: "clean",
    });

    expectManagementAccepted(authority.redoHistoryManagement(documentId));
    expect(computeDirtyState(trimmedDocument, savePoint, FINGERPRINT_B).dirty).toBe(true);

    expectManagementAccepted(authority.eraseHistory(documentId));
    expect(computeDirtyState(trimmedDocument, savePoint, null)).toMatchObject({
      dirty: true,
      historyFingerprint: null,
      savedHistoryFingerprint: FINGERPRINT_A,
      reason: "history-changed",
    });
    const noHistorySavePoint: SavePoint = { ...savePoint, historyFingerprint: null };
    expect(computeDirtyState(trimmedDocument, noHistorySavePoint, null)).toMatchObject({
      dirty: false,
      historyFingerprint: null,
      savedHistoryFingerprint: null,
      reason: "clean",
    });
  });
});
