import { moleculeDocumentFromDraft, type MoleculeDocument } from "@slapgene/core";
import { describe, expect, it } from "vitest";

import { WorkspaceLifecycle } from "../../src/renderer/src/workspace-lifecycle";
import type { DocumentShellSnapshot } from "../../src/renderer/src/document-snapshot";
import type { DocumentOpenSuccess } from "../../src/shared/ipc";

/**
 * The workspace lifecycle opens documents incrementally.
 *
 * The first document builds the authority/workspace pair; every later document
 * registers on the existing authority and opens a session in place. The
 * generation counter, the observation reset and the surface remount belong to
 * the rebuild path only, and a refused registration must change nothing the
 * user can see: no tab, no runtime, no active-document change.
 */

const RESIDUES = "ACGT".repeat(4);

function dnaDocument(documentId: string, name: string): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId,
    name,
    molecule: "dna",
    topology: "linear",
    residues: RESIDUES,
  });
}

/** A document that the core parser must refuse: the residue alphabet forbids it. */
function invalidDocument(documentId: string): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId,
    name: "Bad",
    molecule: "dna",
    topology: "linear",
    residues: "!!!",
  });
}

function openResponse(document: MoleculeDocument, token: string): DocumentOpenSuccess {
  return {
    ok: true,
    documentId: token,
    formatId: "genbank",
    document,
    history: null,
    savedRevision: document.revision,
    savedHistoryFingerprint: null,
    recovered: false,
    diagnostics: [],
  };
}

function caret(position: number): { kind: "caret"; start: number; end: number } {
  return { kind: "caret", start: position, end: position };
}

function insertGg(workspace: ReturnType<typeof workspaceOf>, documentId: string): void {
  const result = workspace.submitOperation(documentId, "surface-map", {
    kind: "insert",
    at: caret(RESIDUES.length),
    residues: "GG",
  });
  expect(result.status).toBe("accepted");
}

function baseSnapshot(): DocumentShellSnapshot {
  return {
    status: "idle",
    message: null,
    busy: false,
    documents: [],
    activeDocumentId: null,
    activePanel: "map",
    selection: { spans: [], caret: null },
    generation: 0,
    inspection: null,
  };
}

interface Harness {
  readonly lifecycle: WorkspaceLifecycle;
  readonly published: DocumentShellSnapshot[];
  readonly counts: { refresh: number; resetObservations: number; workspaceRebuilt: number };
}

function harness(): Harness {
  let current: DocumentShellSnapshot = baseSnapshot();
  const published: DocumentShellSnapshot[] = [];
  const counts = { refresh: 0, resetObservations: 0, workspaceRebuilt: 0 };
  const lifecycle = new WorkspaceLifecycle({
    snapshot: () => current,
    publish: (next) => {
      published.push(next);
      current = next;
    },
    refresh: () => {
      counts.refresh += 1;
    },
    resetObservations: () => {
      counts.resetObservations += 1;
    },
    workspaceRebuilt: () => {
      counts.workspaceRebuilt += 1;
    },
  });
  return { lifecycle, published, counts };
}

function workspaceOf(lifecycle: WorkspaceLifecycle) {
  const workspace = lifecycle.workspace;
  if (workspace === null) {
    throw new Error("workspace was not built");
  }
  return workspace;
}

describe("workspace lifecycle: incremental document registration", () => {
  it("preserves explicit null on open while omitted create History seeds a new root", () => {
    const { lifecycle } = harness();
    const opened = dnaDocument("doc-no-history", "No History");
    lifecycle.acceptOpenedDocument(openResponse(opened, "token-open"));
    expect(workspaceOf(lifecycle).history(opened.documentId)).toBeNull();

    const created = dnaDocument("doc-created", "Created");
    lifecycle.acceptOpenedDocument(
      { ...openResponse(created, "token-created"), savedRevision: null },
      false,
    );
    const createdHistory = workspaceOf(lifecycle).history(created.documentId);
    expect(createdHistory?.events).toHaveLength(1);
  });

  it("opens a second document in place: no rebuild, no generation bump, undo survives", () => {
    const { lifecycle, counts } = harness();
    const a = dnaDocument("doc-a", "Plasmid A");
    lifecycle.acceptOpenedDocument(openResponse(a, "token-a"));
    const workspace = workspaceOf(lifecycle);
    expect(lifecycle.generation).toBe(1);
    expect(counts.workspaceRebuilt).toBe(1);
    expect(counts.resetObservations).toBe(1);

    // One committed edit on A, exactly like a user gesture.
    insertGg(workspace, "doc-a");
    expect(workspace.canUndo("doc-a")).toBe(true);

    const b = dnaDocument("doc-b", "Plasmid B");
    lifecycle.acceptOpenedDocument(openResponse(b, "token-b"));

    // The incremental path: same workspace, same generation, no remount hooks.
    expect(lifecycle.workspace).toBe(workspace);
    expect(lifecycle.generation).toBe(1);
    expect(counts.workspaceRebuilt).toBe(1);
    expect(counts.resetObservations).toBe(1);
    expect(lifecycle.activeDocumentId()).toBe("doc-b");
    expect(lifecycle.runtimes.has("doc-b")).toBe(true);
    // The acceptance criterion: A's undo still works after opening B.
    expect(lifecycle.workspace?.canUndo("doc-a")).toBe(true);
    const undone = lifecycle.workspace?.undo("doc-a");
    expect(undone?.status).toBe("accepted");
    if (undone?.status === "accepted") {
      expect(undone.document.residues).toBe(RESIDUES);
    }
  });

  it("publishes an error and adds no tab when the registration is refused", () => {
    const { lifecycle, published } = harness();
    const a = dnaDocument("doc-a", "Plasmid A");
    lifecycle.acceptOpenedDocument(openResponse(a, "token-a"));
    const workspace = workspaceOf(lifecycle);
    const publishedBefore = published.length;

    lifecycle.acceptOpenedDocument(openResponse(invalidDocument("doc-bad"), "token-bad"));

    const last = published.at(-1);
    expect(last?.status).toBe("error");
    expect(last?.message).toContain("rejected the opened document");
    expect(lifecycle.workspace?.isOpen("doc-bad")).toBe(false);
    expect(lifecycle.runtimes.has("doc-bad")).toBe(false);
    expect(lifecycle.activeDocumentId()).toBe("doc-a");
    expect(lifecycle.generation).toBe(1);
    expect(lifecycle.workspace).toBe(workspace);
    expect(published.length).toBeGreaterThan(publishedBefore);
  });

  it("opens several records in one batch, keeping the first ticked record active", () => {
    const { lifecycle, counts } = harness();
    const a = dnaDocument("doc-a", "Plasmid A");
    lifecycle.acceptOpenedDocument(openResponse(a, "token-a"));
    const b = dnaDocument("doc-b", "Plasmid B");
    const c = dnaDocument("doc-c", "Plasmid C");

    lifecycle.acceptOpenedRecords([openResponse(b, "token-b"), openResponse(c, "token-c")]);

    expect(lifecycle.generation).toBe(1);
    expect(counts.workspaceRebuilt).toBe(1);
    expect(counts.resetObservations).toBe(1);
    const workspace = workspaceOf(lifecycle);
    expect(workspace.isOpen("doc-b")).toBe(true);
    expect(workspace.isOpen("doc-c")).toBe(true);
    expect(lifecycle.activeDocumentId()).toBe("doc-b");
    expect(lifecycle.runtimes.has("doc-b")).toBe(true);
    expect(lifecycle.runtimes.has("doc-c")).toBe(true);
  });

  it("rolls a refused batch back: no runtime, no tab, no partial registration", () => {
    const { lifecycle } = harness();
    const a = dnaDocument("doc-a", "Plasmid A");
    lifecycle.acceptOpenedDocument(openResponse(a, "token-a"));
    const b = dnaDocument("doc-b", "Plasmid B");
    const bad = invalidDocument("doc-bad");

    lifecycle.acceptOpenedRecords([openResponse(b, "token-b"), openResponse(bad, "token-bad")]);

    expect(lifecycle.workspace?.isOpen("doc-b")).toBe(false);
    expect(lifecycle.runtimes.has("doc-b")).toBe(false);
    expect(lifecycle.runtimes.has("doc-bad")).toBe(false);
    // The rolled-back registration left the authority exactly as it was.
    expect(lifecycle.workspace?.authorityRef().getDocument("doc-b")).toBeNull();
    expect(lifecycle.activeDocumentId()).toBe("doc-a");
    expect(lifecycle.generation).toBe(1);
  });

  it("leaves no runtime when a first batch needs a rebuild and is refused", () => {
    const { lifecycle, published } = harness();

    lifecycle.acceptOpenedRecords([openResponse(invalidDocument("doc-bad"), "token-bad")]);

    const last = published.at(-1);
    expect(last?.status).toBe("error");
    expect(last?.message).toContain("rejected the opened document");
    expect(lifecycle.workspace).toBeNull();
    expect(lifecycle.generation).toBe(0);
    expect(lifecycle.runtimes.size).toBe(0);
  });

  it("leaves the workspace and runtimes untouched when a batch is refused after a close", () => {
    const { lifecycle } = harness();
    lifecycle.acceptOpenedDocument(openResponse(dnaDocument("doc-a", "Plasmid A"), "token-a"));
    lifecycle.acceptOpenedDocument(openResponse(dnaDocument("doc-b", "Plasmid B"), "token-b"));
    const workspaceBefore = workspaceOf(lifecycle);
    lifecycle.close("doc-b");

    // The reopened id no longer forces a rebuild: the batch registers in
    // place, and the refused registration rolls the whole batch back.
    lifecycle.acceptOpenedRecords([
      openResponse(dnaDocument("doc-b", "Plasmid B"), "token-b2"),
      openResponse(invalidDocument("doc-bad"), "token-bad"),
    ]);

    expect(lifecycle.workspace).toBe(workspaceBefore);
    expect(workspaceBefore.isOpen("doc-a")).toBe(true);
    expect(workspaceBefore.isOpen("doc-b")).toBe(false);
    expect(workspaceBefore.authorityRef().getDocument("doc-a")).not.toBeNull();
    expect(workspaceBefore.authorityRef().getDocument("doc-b")).toBeNull();
    expect(lifecycle.runtimes.has("doc-b")).toBe(false);
    expect(lifecycle.runtimes.has("doc-bad")).toBe(false);
    expect(lifecycle.generation).toBe(1);
  });

  it("close drops the document from the authority and keeps siblings usable", () => {
    const { lifecycle } = harness();
    const a = dnaDocument("doc-a", "Plasmid A");
    const b = dnaDocument("doc-b", "Plasmid B");
    lifecycle.acceptOpenedDocument(openResponse(a, "token-a"));
    lifecycle.acceptOpenedDocument(openResponse(b, "token-b"));
    const workspace = workspaceOf(lifecycle);
    insertGg(workspace, "doc-a");

    lifecycle.close("doc-b");

    expect(workspace.isOpen("doc-b")).toBe(false);
    expect(workspace.authorityRef().getDocument("doc-b")).toBeNull();
    expect(lifecycle.runtimes.has("doc-b")).toBe(false);
    expect(lifecycle.activeDocumentId()).toBe("doc-a");
    expect(workspace.authorityRef().getDocument("doc-a")).not.toBeNull();
    expect(workspace.canUndo("doc-a")).toBe(true);
  });

  it("completes close bookkeeping when a surface teardown throws", () => {
    const { lifecycle } = harness();
    const a = dnaDocument("doc-a", "Plasmid A");
    lifecycle.acceptOpenedDocument(openResponse(a, "token-a"));
    const workspace = workspaceOf(lifecycle);
    workspace.attachSurface({
      documentId: "doc-a",
      surfaceId: "surface-throws",
      dispose: () => {
        throw new Error("teardown failed");
      },
    });

    expect(() => lifecycle.close("doc-a")).toThrow(/teardown failed/u);

    // The workspace closed before the teardown error escaped; the authority,
    // runtime and tab order must not keep a stale copy for a later reopen.
    expect(workspace.isOpen("doc-a")).toBe(false);
    expect(workspace.authorityRef().getDocument("doc-a")).toBeNull();
    expect(lifecycle.runtimes.has("doc-a")).toBe(false);

    // The next open registers the fresh response exactly once and opens it.
    lifecycle.acceptOpenedDocument(openResponse(a, "token-a2"));
    expect(workspace.isOpen("doc-a")).toBe(true);
    expect(workspace.authorityRef().getDocument("doc-a")).not.toBeNull();
    expect(lifecycle.activeDocumentId()).toBe("doc-a");
    expect(lifecycle.runtimes.get("doc-a")?.token).toBe("token-a2");
  });

  it("reopens the last closed document in place without a rebuild", () => {
    const { lifecycle, counts } = harness();
    const a = dnaDocument("doc-a", "Plasmid A");
    lifecycle.acceptOpenedDocument(openResponse(a, "token-a"));
    const workspace = workspaceOf(lifecycle);
    lifecycle.close("doc-a");

    expect(workspace.isOpen("doc-a")).toBe(false);
    expect(lifecycle.activeDocumentId()).toBeNull();
    expect(lifecycle.runtimes.size).toBe(0);

    lifecycle.acceptOpenedDocument(openResponse(a, "token-a2"));

    // The workspace object survives with no open documents: reopening the last
    // closed id registers it on the same authority and opens in place, so the
    // rebuild path is never reached again.
    expect(lifecycle.workspace).toBe(workspace);
    expect(lifecycle.generation).toBe(1);
    expect(counts.workspaceRebuilt).toBe(1);
    expect(workspace.isOpen("doc-a")).toBe(true);
    expect(lifecycle.activeDocumentId()).toBe("doc-a");
    expect(lifecycle.runtimes.get("doc-a")?.token).toBe("token-a2");
  });

  it("reopens a closed id in place: same workspace, no generation bump, sibling undo survives", () => {
    const { lifecycle, counts } = harness();
    const a = dnaDocument("doc-a", "Plasmid A");
    const b = dnaDocument("doc-b", "Plasmid B");
    lifecycle.acceptOpenedDocument(openResponse(a, "token-a"));
    const workspace = workspaceOf(lifecycle);
    insertGg(workspace, "doc-a");
    lifecycle.acceptOpenedDocument(openResponse(b, "token-b"));
    lifecycle.close("doc-b");

    // Reopening a closed id no longer rebuilds the pair. The old expectation
    // (generation 2, fresh workspace) pinned the adapter's reopen refusal,
    // which this lane removes: close() dropped the id from the authority, so
    // the lifecycle re-registers it and opens a fresh session in place.
    lifecycle.acceptOpenedDocument(openResponse(b, "token-b2"));

    expect(lifecycle.workspace).toBe(workspace);
    expect(lifecycle.generation).toBe(1);
    expect(counts.workspaceRebuilt).toBe(1);
    expect(counts.resetObservations).toBe(1);
    expect(workspaceOf(lifecycle).isOpen("doc-b")).toBe(true);
    expect(lifecycle.activeDocumentId()).toBe("doc-b");
    expect(lifecycle.runtimes.get("doc-b")?.token).toBe("token-b2");
    // A's undo still reverts A's last edit across the close/reopen cycle.
    const undone = lifecycle.workspace?.undo("doc-a");
    expect(undone?.status).toBe("accepted");
    if (undone?.status === "accepted") {
      expect(undone.document.residues).toBe(RESIDUES);
    }
  });

  it("reopens a previously closed id inside a batch without a rebuild", () => {
    const { lifecycle, counts } = harness();
    const a = dnaDocument("doc-a", "Plasmid A");
    const b = dnaDocument("doc-b", "Plasmid B");
    const c = dnaDocument("doc-c", "Plasmid C");
    lifecycle.acceptOpenedDocument(openResponse(a, "token-a"));
    lifecycle.acceptOpenedDocument(openResponse(b, "token-b"));
    lifecycle.acceptOpenedDocument(openResponse(c, "token-c"));
    const workspace = workspaceOf(lifecycle);
    lifecycle.close("doc-b");

    lifecycle.acceptOpenedRecords([
      openResponse(b, "token-b2"),
      openResponse(dnaDocument("doc-d", "Plasmid D"), "token-d"),
    ]);

    // Same workspace and generation: the closed id re-registers and opens in
    // place next to the never-opened record; the first fresh record stays
    // active and no tab remount hooks fire.
    expect(lifecycle.workspace).toBe(workspace);
    expect(lifecycle.generation).toBe(1);
    expect(counts.workspaceRebuilt).toBe(1);
    expect(counts.resetObservations).toBe(1);
    expect(workspace.isOpen("doc-b")).toBe(true);
    expect(workspace.isOpen("doc-d")).toBe(true);
    expect(lifecycle.activeDocumentId()).toBe("doc-b");
    expect(lifecycle.runtimes.get("doc-b")?.token).toBe("token-b2");
  });
});
