import type {
  AuthoritySeed,
  DocumentAuthority,
  HistoryGraph,
  MoleculeDocument,
  Span,
} from "@slapgene/core";
import { DocumentAuthority as Authority, parseMoleculeDocument } from "@slapgene/core";
import { describe, expect, it, vi } from "vitest";

import { DocumentSession } from "../src/document-session.js";
import { projectDocument } from "../src/projection.js";
import { DocumentWorkspace, WorkspaceError, type WorkspaceErrorCode } from "../src/workspace.js";
import circularJson from "../../core/test/fixtures/annotated-circular.document.json";
import linearJson from "../../core/test/fixtures/annotated-linear.document.json";

function documentFromJson(input: unknown): MoleculeDocument {
  const parsed = parseMoleculeDocument(input);
  if (!parsed.ok) {
    throw new Error(parsed.diagnostics.map((diagnostic) => diagnostic.code).join(", "));
  }
  return parsed.value;
}

const circular = documentFromJson(circularJson);
const linear = documentFromJson(linearJson);

function authorityFrom(seeds: readonly AuthoritySeed[]): DocumentAuthority {
  const result = Authority.create(seeds);
  if (!result.ok) {
    throw new Error(result.diagnostics.map((diagnostic) => diagnostic.code).join(", "));
  }
  return result.value;
}

function makeAuthority(): DocumentAuthority {
  return authorityFrom([{ document: circular }, { document: linear }]);
}

function requireHistory(history: HistoryGraph | null): HistoryGraph {
  if (history === null) {
    throw new Error("Expected a History graph");
  }
  return history;
}

function summaryOf(workspace: DocumentWorkspace, documentId: string) {
  const summary = workspace.snapshot().documents.find((entry) => entry.documentId === documentId);
  if (summary === undefined) {
    throw new Error(`Expected a workspace summary for ${documentId}`);
  }
  return summary;
}

function expectWorkspaceError(action: () => unknown, code: WorkspaceErrorCode): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(WorkspaceError);
    expect((error as WorkspaceError).code).toBe(code);
    return;
  }
  throw new Error(`expected ${code} to be thrown`);
}

function withoutRevision(document: MoleculeDocument): Omit<MoleculeDocument, "revision"> {
  const { revision: _revision, ...rest } = document;
  return rest;
}

const range = (start: number, end: number): Span => ({ kind: "range", start, end });
const caret = (position: number): Span => ({ kind: "caret", start: position, end: position });

describe("DocumentWorkspace", () => {
  it("keeps exactly one authority and one session per document", () => {
    const authority = makeAuthority();
    const workspace = DocumentWorkspace.create({ authority });

    expect(workspace.authorityRef()).toBe(authority);
    const circularSession = workspace.session(circular.documentId);
    const linearSession = workspace.session(linear.documentId);
    expect(circularSession).toBeInstanceOf(DocumentSession);
    expect(circularSession).not.toBe(linearSession);
    // The session reads the same frozen core document; there is no copy.
    expect(circularSession.document()).toBe(authority.getDocument(circular.documentId));
    expect(workspace.document(linear.documentId)).toBe(authority.getDocument(linear.documentId));

    const snapshot = workspace.snapshot();
    expect(snapshot.documents.map((entry) => entry.documentId).sort()).toEqual(
      [circular.documentId, linear.documentId].sort(),
    );
    expect(snapshot.activeDocumentId).toBe(circular.documentId);

    const result = workspace.submitOperation(circular.documentId, "surface-a", {
      kind: "insert",
      at: caret(0),
      residues: "GG",
    });
    expect(result.status).toBe("accepted");
    expect(workspace.revision(circular.documentId)).toBe(circular.revision + 1);
    expect(authority.getDocument(circular.documentId)?.revision).toBe(circular.revision + 1);
    expect(authority.getDocument(linear.documentId)?.revision).toBe(linear.revision);
    // No operation created a second document store or changed the document set.
    expect(authority.listDocumentIds()).toHaveLength(2);
    expect(workspace.listDocuments()).toHaveLength(2);
    expect(workspace.session(circular.documentId).document()).toBe(
      authority.getDocument(circular.documentId),
    );
  });

  it("keeps explicit null History distinct from an omitted seeded root", () => {
    const authority = authorityFrom([{ document: circular, history: null }, { document: linear }]);
    const workspace = DocumentWorkspace.create({ authority });

    expect(authority.getHistory(circular.documentId)).toBeNull();
    expect(workspace.history(circular.documentId)).toBeNull();
    expect(workspace.session(circular.documentId).history()).toBeNull();
    expect(summaryOf(workspace, circular.documentId).historyEvents).toBeNull();
    expect(workspace.document(circular.documentId)).toBe(
      authority.getDocument(circular.documentId),
    );

    expect(requireHistory(workspace.history(linear.documentId)).events).toHaveLength(1);
    expect(summaryOf(workspace, linear.documentId).historyEvents).toBe(1);
  });

  it("reports erased History as null while management undo restores it", () => {
    const authority = makeAuthority();
    const workspace = DocumentWorkspace.create({ authority });
    const originalEvents = requireHistory(workspace.history(circular.documentId)).events.length;

    const erased = authority.eraseHistory(circular.documentId);
    expect(erased.ok).toBe(true);
    expect(workspace.history(circular.documentId)).toBeNull();
    expect(workspace.session(circular.documentId).history()).toBeNull();
    expect(summaryOf(workspace, circular.documentId).historyEvents).toBeNull();
    expect(authority.canUndoHistoryManagement(circular.documentId)).toBe(true);

    const restored = authority.undoHistoryManagement(circular.documentId);
    expect(restored.ok).toBe(true);
    expect(requireHistory(workspace.history(circular.documentId)).events).toHaveLength(
      originalEvents,
    );
    expect(summaryOf(workspace, circular.documentId).historyEvents).toBe(originalEvents);
  });

  it("opens a subset and names unknown or not-open addressing", () => {
    const authority = makeAuthority();
    const workspace = DocumentWorkspace.create({
      authority,
      openDocumentIds: [circular.documentId],
    });

    expect(workspace.listDocuments()).toEqual([circular.documentId]);
    expectWorkspaceError(
      () => workspace.document(linear.documentId),
      "workspace.document-not-open",
    );
    expectWorkspaceError(() => workspace.activate("doc-missing"), "workspace.unknown-document");
    expectWorkspaceError(() => workspace.open("doc-missing"), "workspace.unknown-document");
    expectWorkspaceError(
      () =>
        DocumentWorkspace.create({
          authority,
          openDocumentIds: ["doc-missing"],
        }),
      "workspace.unknown-document",
    );

    workspace.open(linear.documentId);
    expect(workspace.activeDocumentId()).toBe(linear.documentId);
    expect(workspace.document(linear.documentId).documentId).toBe(linear.documentId);
  });

  it("closing a document disposes its surfaces and rejects later operations", () => {
    const authority = makeAuthority();
    const workspace = DocumentWorkspace.create({ authority });
    const disposeA = vi.fn();
    const disposeB = vi.fn();
    workspace.attachSurface({
      documentId: circular.documentId,
      surfaceId: "surface-a",
      dispose: disposeA,
    });
    workspace.attachSurface({
      documentId: circular.documentId,
      surfaceId: "surface-b",
      dispose: disposeB,
    });
    workspace.attachSurface({
      documentId: linear.documentId,
      surfaceId: "surface-c",
      dispose: vi.fn(),
    });
    const retired = workspace.session(circular.documentId);

    workspace.close(circular.documentId);

    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(disposeB).toHaveBeenCalledTimes(1);
    expect(workspace.isOpen(circular.documentId)).toBe(false);
    expect(workspace.activeDocumentId()).toBe(linear.documentId);
    expect(workspace.snapshot().closedDocumentIds).toEqual([circular.documentId]);
    expect(workspace.snapshot().documents.map((entry) => entry.documentId)).toEqual([
      linear.documentId,
    ]);

    expectWorkspaceError(
      () => workspace.document(circular.documentId),
      "workspace.closed-document",
    );
    expectWorkspaceError(() => workspace.undo(circular.documentId), "workspace.closed-document");
    // `open` no longer refuses a closed id: it reopens it with a fresh session
    // (see the reopen test below), so the old pin is replaced there. The
    // double-close refusal stays: a second close is still explicit.
    expectWorkspaceError(() => workspace.close(circular.documentId), "workspace.closed-document");
    expectWorkspaceError(
      () =>
        workspace.attachSurface({
          documentId: circular.documentId,
          surfaceId: "surface-late",
          dispose: vi.fn(),
        }),
      "workspace.closed-document",
    );
    // The retained session cannot operate on the closed document either.
    expect(() => retired.document()).toThrow(/closed/u);
    expect(() => retired.canUndo()).toThrow(/closed/u);

    // The other document remains fully operable.
    const accepted = workspace.submitOperation(linear.documentId, "surface-c", {
      kind: "insert",
      at: caret(0),
      residues: "TT",
    });
    expect(accepted.status).toBe("accepted");
    expect(workspace.revision(linear.documentId)).toBe(linear.revision + 1);
  });

  it("reopens a closed id in place with a fresh session and inert stale handles", () => {
    const authority = makeAuthority();
    const workspace = DocumentWorkspace.create({ authority });
    const disposeA = vi.fn();
    workspace.attachSurface({
      documentId: circular.documentId,
      surfaceId: "surface-a",
      dispose: disposeA,
    });
    const retired = workspace.session(circular.documentId);

    workspace.close(circular.documentId);
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(workspace.snapshot().closedDocumentIds).toEqual([circular.documentId]);

    // Reopening the closed id drops the marker and starts a fresh session,
    // exactly as the never-opened path does. The workspace and the other
    // document stay in place; nothing is rebuilt.
    const reopened = workspace.open(circular.documentId);
    expect(reopened).not.toBe(retired);
    expect(workspace.isOpen(circular.documentId)).toBe(true);
    expect(workspace.activeDocumentId()).toBe(circular.documentId);
    expect(workspace.snapshot().closedDocumentIds).toEqual([]);

    // The reopened session reads the authority document and its revision.
    expect(reopened.document()).toBe(authority.getDocument(circular.documentId));
    expect(workspace.revision(circular.documentId)).toBe(
      authority.getDocument(circular.documentId)?.revision,
    );

    // Stale handles from the closed session stay inert: the surfaces were
    // unbound at close, and the disposed session cannot operate.
    expect(workspace.surfaceIds(circular.documentId)).toEqual([]);
    expectWorkspaceError(
      () => workspace.documentForSurface("surface-a"),
      "workspace.unknown-surface",
    );
    expect(workspace.detachSurface(circular.documentId, "surface-a")).toBe(false);
    expect(() => retired.document()).toThrow(/closed/u);
    expect(() => retired.canUndo()).toThrow(/closed/u);

    // The reopened document is fully operable, including a new surface with
    // the id the closed session used.
    workspace.attachSurface({
      documentId: circular.documentId,
      surfaceId: "surface-a",
      dispose: vi.fn(),
    });
    const revisionBeforeEdit = workspace.revision(circular.documentId);
    const accepted = workspace.submitOperation(circular.documentId, "surface-a", {
      kind: "insert",
      at: caret(0),
      residues: "GG",
    });
    expect(accepted.status).toBe("accepted");
    // The workspace reads the authority revision; it has no counter of its own.
    expect(workspace.revision(circular.documentId)).toBe(revisionBeforeEdit + 1);
    expect(authority.getDocument(circular.documentId)?.revision).toBe(revisionBeforeEdit + 1);

    // close() works again on the reopened id, and a second close is refused.
    workspace.close(circular.documentId);
    expectWorkspaceError(() => workspace.close(circular.documentId), "workspace.closed-document");
  });

  it("keeps selection per document and per surface in core", () => {
    const authority = makeAuthority();
    const workspace = DocumentWorkspace.create({ authority });
    const eventsBefore = requireHistory(workspace.history(circular.documentId)).events.length;

    const first = workspace.selectRange(circular.documentId, "surface-a", [range(10, 20)]);
    const second = workspace.setCaret(circular.documentId, "surface-b", 3);
    const third = workspace.selectRange(linear.documentId, "surface-c", [range(0, 5)]);
    for (const result of [first, second, third]) {
      expect(result.status).toBe("accepted");
      expect(result.status === "accepted" ? result.scope : null).toBe("selection");
    }

    expect(workspace.selection(circular.documentId, "surface-a").spans).toEqual([range(10, 20)]);
    expect(workspace.selection(circular.documentId, "surface-b").caret).toBe(3);
    expect(workspace.selection(linear.documentId, "surface-c").spans).toEqual([range(0, 5)]);
    expect(workspace.selection(circular.documentId, "surface-a").caret).toBeNull();
    expect(requireHistory(workspace.history(circular.documentId)).events.length).toBe(eventsBefore);
    expect(workspace.revision(circular.documentId)).toBe(circular.revision);

    workspace.attachSurface({
      documentId: circular.documentId,
      surfaceId: "surface-a",
      dispose: vi.fn(),
    });
    expect(workspace.selectionForSurface("surface-a").spans).toEqual([range(10, 20)]);
    expect(workspace.documentForSurface("surface-a")).toBe(circular.documentId);
    expectWorkspaceError(
      () => workspace.selectionForSurface("surface-unknown"),
      "workspace.unknown-surface",
    );
    expectWorkspaceError(
      () =>
        workspace.attachSurface({
          documentId: linear.documentId,
          surfaceId: "surface-a",
          dispose: vi.fn(),
        }),
      "workspace.surface-conflict",
    );
  });

  it("routes undo and redo to the addressed document only", () => {
    const authority = makeAuthority();
    const workspace = DocumentWorkspace.create({ authority });

    workspace.submitOperation(circular.documentId, "surface-a", {
      kind: "insert",
      at: caret(6),
      residues: "GG",
    });
    workspace.submitOperation(linear.documentId, "surface-c", {
      kind: "replace",
      span: range(0, 3),
      residues: "AAA",
    });
    const editedCircular = workspace.document(circular.documentId);
    const editedLinear = workspace.document(linear.documentId);

    expect(workspace.canUndo(circular.documentId)).toBe(true);
    expect(workspace.canUndo(linear.documentId)).toBe(true);

    const undo = workspace.undo(circular.documentId);
    expect(undo.status).toBe("accepted");
    expect(withoutRevision(workspace.document(circular.documentId))).toEqual(
      withoutRevision(circular),
    );
    expect(withoutRevision(workspace.document(linear.documentId))).toEqual(
      withoutRevision(editedLinear),
    );
    expect(workspace.canRedo(circular.documentId)).toBe(true);
    expect(workspace.canRedo(linear.documentId)).toBe(false);

    const redo = workspace.redo(circular.documentId);
    expect(redo.status).toBe("accepted");
    expect(withoutRevision(workspace.document(circular.documentId))).toEqual(
      withoutRevision(editedCircular),
    );
    expect(withoutRevision(workspace.document(linear.documentId))).toEqual(
      withoutRevision(editedLinear),
    );
  });

  it("invalidates redo per document without touching the other document", () => {
    const authority = makeAuthority();
    const workspace = DocumentWorkspace.create({ authority });

    workspace.submitOperation(circular.documentId, "surface-a", {
      kind: "insert",
      at: caret(0),
      residues: "GG",
    });
    workspace.undo(circular.documentId);
    expect(workspace.canRedo(circular.documentId)).toBe(true);

    // A new edit on the other document must not clear the first document's redo.
    workspace.submitOperation(linear.documentId, "surface-c", {
      kind: "insert",
      at: caret(0),
      residues: "TT",
    });
    expect(workspace.canRedo(circular.documentId)).toBe(true);
    expect(workspace.redo(circular.documentId).status).toBe("accepted");

    // A new edit on the addressed document clears its own redo only.
    workspace.undo(circular.documentId);
    expect(workspace.canRedo(circular.documentId)).toBe(true);
    workspace.submitOperation(circular.documentId, "surface-a", {
      kind: "insert",
      at: caret(1),
      residues: "C",
    });
    expect(workspace.canRedo(circular.documentId)).toBe(false);
    expect(workspace.redo(circular.documentId).status).toBe("rejected");

    workspace.undo(linear.documentId);
    expect(workspace.canRedo(linear.documentId)).toBe(true);
    workspace.submitOperation(circular.documentId, "surface-a", {
      kind: "insert",
      at: caret(2),
      residues: "A",
    });
    expect(workspace.canRedo(linear.documentId)).toBe(true);
  });

  it("disposes all sessions and rejects later addressing", () => {
    const authority = makeAuthority();
    const workspace = DocumentWorkspace.create({ authority });
    const dispose = vi.fn();
    workspace.attachSurface({
      documentId: circular.documentId,
      surfaceId: "surface-a",
      dispose,
    });

    workspace.dispose();

    expect(dispose).toHaveBeenCalledTimes(1);
    expectWorkspaceError(() => workspace.document(circular.documentId), "workspace.disposed");
    expectWorkspaceError(() => workspace.snapshot(), "workspace.disposed");
    // Disposal is idempotent.
    workspace.dispose();
  });

  it("shares one projection snapshot and refreshes it across edit and undo", () => {
    const authority = makeAuthority();
    const workspace = DocumentWorkspace.create({ authority });
    const session = workspace.session(circular.documentId);

    const initial = session.projectionSnapshotForCurrentDocument();
    expect(session.projectionSnapshotForCurrentDocument()).toBe(initial);
    expect(initial.source).toBe(session.document());

    workspace.submitOperation(circular.documentId, "surface-a", {
      kind: "insert",
      at: caret(0),
      residues: "GGGGGGGGGG",
    });
    const afterEdit = session.projectionSnapshotForCurrentDocument();
    expect(afterEdit).not.toBe(initial);
    expect(afterEdit.source).toBe(session.document());
    expect(afterEdit.source).not.toBe(initial.source);

    const editedProjection = projectDocument(
      session.document(),
      { surfaceId: "surface-a" },
      afterEdit,
    );
    expect(editedProjection.sequenceData.primers[0]).toMatchObject({ start: 20, end: 39 });
    expect(editedProjection.diagnostics.map((diagnostic) => diagnostic.code)).toEqual([
      "adapter.primer-binding-healed",
      "adapter.primer-binding-healed",
    ]);

    workspace.undo(circular.documentId);
    const afterUndo = session.projectionSnapshotForCurrentDocument();
    expect(afterUndo).not.toBe(afterEdit);
    expect(afterUndo.source).toBe(session.document());
    const restored = projectDocument(session.document(), { surfaceId: "surface-a" }, afterUndo);
    expect(restored.sequenceData.primers[0]).toMatchObject({ start: 10, end: 29 });
    expect(restored.diagnostics).toEqual([]);
  });

  it("keeps projection snapshots isolated between documents with equal id and revision", () => {
    const other = documentFromJson({
      ...circular,
      residues: "ACGT".repeat(60),
      features: [],
      translations: [],
    });
    expect(other.documentId).toBe(circular.documentId);
    expect(other.revision).toBe(circular.revision);
    const firstAuthority = authorityFrom([{ document: other }]);
    const secondAuthority = authorityFrom([{ document: circular }]);
    const firstSession = DocumentWorkspace.create({ authority: firstAuthority }).session(
      circular.documentId,
    );
    const secondSession = DocumentWorkspace.create({ authority: secondAuthority }).session(
      circular.documentId,
    );
    const first = firstSession.projectionSnapshotForCurrentDocument();
    const second = secondSession.projectionSnapshotForCurrentDocument();
    expect(first).not.toBe(second);
    expect(first.source).not.toBe(second.source);
  });
});
