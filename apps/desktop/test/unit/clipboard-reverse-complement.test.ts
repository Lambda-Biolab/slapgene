import { moleculeDocumentFromDraft, type Feature, type MoleculeDocument } from "@slapgene/core";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  planClipboardPaste,
  submitClipboardPaste,
} from "../../src/renderer/src/clipboard-commands";
import {
  planPaste,
  rememberCopiedAnnotations,
  type PasteAnnotations,
} from "../../src/renderer/src/clipboard";
import { DocumentStore } from "../../src/renderer/src/document-store";
import type { SlapGeneBridge } from "../../src/shared/ipc";

function dnaDocument(): MoleculeDocument {
  return moleculeDocumentFromDraft({
    documentId: "doc-rc-paste",
    name: "Reverse complement paste plasmid",
    molecule: "dna",
    topology: "linear",
    residues: "AACGTTTT",
    features: [],
    primers: [],
  });
}

async function storeWith(document: MoleculeDocument, clipboard: string): Promise<DocumentStore> {
  const bridge = {
    inspectRecords: async () => ({
      ok: true as const,
      documentId: "token-rc",
      formatId: "genbank" as const,
      document,
      history: null,
      savedRevision: 0,
      recovered: false,
      diagnostics: [],
    }),
    readClipboardText: async () => ({ ok: true as const, text: clipboard }),
  } as unknown as SlapGeneBridge;
  vi.stubGlobal("window", { slapgene: bridge });
  const store = new DocumentStore();
  await store.openDocument();
  return store;
}

afterEach(() => {
  rememberCopiedAnnotations("", null);
  vi.unstubAllGlobals();
});

describe("planPaste reverse complement", () => {
  it("inserts or replaces the reverse complement of the normalised clipboard text", () => {
    const document = dnaDocument();
    expect(
      planPaste(document, { spans: [], caret: 2 }, " aacg\n", { reverseComplement: true }),
    ).toEqual({
      ok: true,
      operation: {
        kind: "insert",
        at: { kind: "caret", start: 2, end: 2 },
        residues: "CGTT",
      },
      insertedLength: 4,
      residues: "CGTT",
    });
    expect(
      planPaste(document, { spans: [{ kind: "range", start: 1, end: 3 }], caret: null }, "aacg", {
        reverseComplement: true,
      }),
    ).toEqual({
      ok: true,
      operation: {
        kind: "replace",
        span: { kind: "range", start: 1, end: 3 },
        residues: "CGTT",
      },
      insertedLength: 4,
      residues: "CGTT",
    });
  });

  it("still refuses a non-DNA document and a non-IUPAC residue", () => {
    const protein = moleculeDocumentFromDraft({
      documentId: "doc-protein",
      name: "Protein",
      molecule: "protein",
      topology: "linear",
      residues: "MKAV",
    });
    expect(
      planPaste(protein, { spans: [], caret: 0 }, "ACGT", { reverseComplement: true }),
    ).toMatchObject({ ok: false, code: "paste.not-dna" });
    expect(
      planPaste(dnaDocument(), { spans: [], caret: 0 }, "AC5T", { reverseComplement: true }),
    ).toMatchObject({
      ok: false,
      code: "paste.non-iupac",
    });
  });
});

describe("reverse-complement paste transaction", () => {
  it("pastes as one undoable replace and never transfers forward-orientation annotations", async () => {
    const document = dnaDocument();
    const store = await storeWith(document, "AACG");
    const annotations: PasteAnnotations = {
      features: [
        {
          name: "Forward feature",
          type: "misc_feature",
          strand: "forward",
          color: null,
          qualifiers: [],
          metadata: {},
          segments: [{ start: 0, end: 4 }],
        },
      ],
      primers: [],
      clippedFeatures: 0,
    };
    // Even if remembering happens to match the transformed residues, a
    // reverse-complement paste must not transfer the forward annotations.
    rememberCopiedAnnotations("CGTT", annotations);
    store.selectSpans([{ kind: "range", start: 0, end: 4 }]);

    const draft = await planClipboardPaste(store, document, { reverseComplement: true });
    if (draft === null) throw new Error("expected a reverse-complement paste draft");
    expect(draft.reverseComplement).toBe(true);
    expect(draft.plan.residues).toBe("CGTT");
    expect(draft.annotations).toBeNull();
    expect(draft.splitFeatures).toEqual([]);

    const before = store.getSnapshot().documents[0];
    if (before === undefined) throw new Error("expected an open document summary");
    submitClipboardPaste(store, draft, true);

    const workspace = store.currentWorkspace();
    if (workspace === null) throw new Error("workspace was not built");
    const after = workspace.document(document.documentId);
    expect(after.residues).toBe("CGTTTTTT");
    expect(after.features).toEqual([]);
    expect(after.revision).toBe(before.revision + 1);
    expect(store.getSnapshot().documents[0]?.historyEvents).toBe(2);
    expect(store.getSnapshot().message).toContain("reverse complement");
    expect(store.getSnapshot().message).toContain("without annotations");

    expect(store.undo()).toBe(true);
    expect(workspace.document(document.documentId).residues).toBe("AACGTTTT");
    expect(workspace.document(document.documentId).features).toEqual([]);
  });

  it("drops a copied feature from the draft even when the clipboard is a palindrome", async () => {
    const document = moleculeDocumentFromDraft({
      documentId: "doc-palindrome",
      name: "Palindrome plasmid",
      molecule: "dna",
      topology: "linear",
      residues: "ACGTACGT",
    });
    const store = await storeWith(document, "ACGT");
    const feature: Feature = {
      id: "feat-copy",
      name: "Copied feature",
      type: "misc_feature",
      strand: "forward",
      location: { kind: "single", segments: [{ start: 0, end: 4 }] },
      color: null,
      qualifiers: [],
      originNodeId: null,
      metadata: {},
    };
    rememberCopiedAnnotations("ACGT", {
      features: [
        {
          name: feature.name,
          type: feature.type,
          strand: feature.strand,
          color: feature.color,
          qualifiers: feature.qualifiers,
          metadata: feature.metadata,
          segments: [{ start: 0, end: 4 }],
        },
      ],
      primers: [],
      clippedFeatures: 0,
    });
    store.selectSpans([{ kind: "range", start: 0, end: 4 }]);

    const draft = await planClipboardPaste(store, document, { reverseComplement: true });
    if (draft === null) throw new Error("expected a reverse-complement paste draft");
    expect(draft.annotations).toBeNull();
    submitClipboardPaste(store, draft, true);
    const after = store.currentWorkspace()?.document(document.documentId);
    expect(after?.residues).toBe("ACGTACGT");
    expect(after?.features).toEqual([]);
  });
});
