import { moleculeDocumentFromDraft, type Feature, type MoleculeDocument } from "@slapgene/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DocumentStore } from "../../src/renderer/src/document-store";
import type { SlapGeneBridge } from "../../src/shared/ipc";

/**
 * `DocumentStore.reverseComplement` unit tests. The store is driven through its
 * own open seam: a stub `window.slapgene` bridge returns one document, the real
 * core authority and workspace are built, and the flip then runs exactly like
 * it does in the renderer. No component, dialog or OVE surface is needed: the
 * store publishes the one status message on its own snapshot.
 */

const RESIDUES = "ACGTAAAA";
/** The whole-document reverse complement, computed once for the assertions. */
const FLIPPED = "TTTTACGT";

function feature(id: string, start: number, end: number): Feature {
  return {
    id,
    name: "lac",
    type: "misc_feature",
    strand: "forward",
    location: { kind: "single", segments: [{ start, end }] },
    color: null,
    qualifiers: [],
    originNodeId: null,
    metadata: {},
  };
}

function dnaDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-flip",
    name: "Flip test plasmid",
    molecule: "dna",
    topology: "circular",
    residues: RESIDUES,
    features: [feature("feat-1", 1, 4)],
    primers: [],
  });
}

function proteinDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-protein",
    name: "Flip test protein",
    molecule: "protein",
    topology: "linear",
    residues: "MRGKPT",
    features: [],
    primers: [],
  });
}

function rnaDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-rna",
    name: "Flip test RNA",
    molecule: "rna",
    topology: "linear",
    residues: "AUGCAUUAG",
    features: [],
    primers: [],
  });
}

/** Seed one document into the store through the open seam. */
async function storeWith(document: MoleculeDocument | null): Promise<DocumentStore> {
  const bridge = {
    inspectRecords: async () =>
      document === null
        ? { ok: false, code: "cancelled", message: "cancelled" }
        : {
            ok: true,
            documentId: "token-1",
            formatId: "genbank" as const,
            document,
            history: null,
            savedRevision: 0,
            recovered: false,
            diagnostics: [],
          },
  } as unknown as SlapGeneBridge;
  vi.stubGlobal("window", { slapgene: bridge });
  const store = new DocumentStore();
  await store.openDocument();
  return store;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DocumentStore.reverseComplement", () => {
  it("refuses no-document by name before any command exists", async () => {
    const store = await storeWith(null);
    const before = store.getSnapshot();
    const result = store.reverseComplement();
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe("no-document");
    expect(result.refusal).toBeNull();
    // The refusal message is the one status-bar message, and nothing else moved.
    expect(store.getSnapshot().message).toBe(result.message);
    expect(store.getSnapshot().documents).toEqual(before.documents);
  });

  it("refuses protein and RNA documents as not-dna, naming the molecule", async () => {
    const protein = await storeWith(proteinDocument());
    const proteinResult = protein.reverseComplement();
    expect(proteinResult.ok).toBe(false);
    if (proteinResult.ok) throw new Error("expected a refusal");
    expect(proteinResult.code).toBe("not-dna");
    expect(proteinResult.message).toContain("PROTEIN");
    expect(protein.getSnapshot().message).toBe(proteinResult.message);

    const rna = await storeWith(rnaDocument());
    const rnaResult = rna.reverseComplement();
    expect(rnaResult.ok).toBe(false);
    if (rnaResult.ok) throw new Error("expected a refusal");
    expect(rnaResult.code).toBe("not-dna");
    expect(rnaResult.message).toContain("RNA");
  });

  it("flips with one command: one revision, one History node, named warnings zero", async () => {
    const store = await storeWith(dnaDocument());
    const workspace = store.currentWorkspace();
    if (workspace === null) throw new Error("workspace was not built");
    const before = workspace.document("doc-flip");
    expect(before.revision).toBe(0);

    const result = store.reverseComplement();
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected acceptance");
    expect(result.length).toBe(RESIDUES.length);
    // A clean whole-document flip remaps every annotation faithfully, so the
    // core apply reports no warnings; the status text must not claim that no
    // annotation was adjusted when the feature span was in fact mirrored.
    expect(result.annotationWarnings).toBe(0);
    expect(result.message).toContain(String(RESIDUES.length));
    expect(result.message).toContain("0 annotation warnings");
    expect(store.getSnapshot().message).toBe(result.message);

    const after = workspace.document("doc-flip");
    expect(after.residues).toBe(FLIPPED);
    expect(after.revision).toBe(before.revision + 1);
    expect(after.features).toHaveLength(1);
    // The single segment [1,4) mirrors to [len-4, len-1) and the strand flips.
    const location = after.features[0]?.location;
    expect(location?.segments).toEqual([{ start: RESIDUES.length - 4, end: RESIDUES.length - 1 }]);
    expect(after.features[0]?.strand).toBe("reverse");

    // One History node and it is the whole-molecule flip.
    const summary = store.getSnapshot().documents.find((entry) => entry.documentId === "doc-flip");
    expect(summary?.historyEvents).toBe(2);
    expect(summary?.canUndo).toBe(true);
    const history = workspace.history("doc-flip");
    if (history === null) throw new Error("expected History for the created document");
    expect(history.events.at(-1)?.operation.label).toBe("Reverse complement whole molecule");
  });

  it("undoes the flip with one step back to the original residues and span", async () => {
    const store = await storeWith(dnaDocument());
    const workspace = store.currentWorkspace();
    if (workspace === null) throw new Error("workspace was not built");
    const before = workspace.document("doc-flip");

    expect(store.reverseComplement().ok).toBe(true);
    store.undo();

    const undone = workspace.document("doc-flip");
    expect(undone.residues).toBe(before.residues);
    expect(undone.features).toEqual(before.features);
  });

  it("redoes the flip after undo, restoring the flipped residues and mirrored span", async () => {
    const store = await storeWith(dnaDocument());
    const workspace = store.currentWorkspace();
    if (workspace === null) throw new Error("workspace was not built");

    expect(store.reverseComplement().ok).toBe(true);
    const flipped = workspace.document("doc-flip");
    store.undo();
    expect(workspace.document("doc-flip").residues).toBe(RESIDUES);

    expect(store.redo()).toBe(true);

    const redone = workspace.document("doc-flip");
    expect(redone.residues).toBe(FLIPPED);
    expect(redone.features).toEqual(flipped.features);
    expect(redone.features[0]?.strand).toBe("reverse");
    expect(redone.features[0]?.location.segments).toEqual([
      { start: RESIDUES.length - 4, end: RESIDUES.length - 1 },
    ]);
    const summary = store.getSnapshot().documents.find((entry) => entry.documentId === "doc-flip");
    expect(summary?.canRedo).toBe(false);
    expect(summary?.canUndo).toBe(true);
  });
});
