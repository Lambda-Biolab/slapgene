/**
 * Incremental document registration on an existing authority.
 *
 * Opening or closing one document must not rebuild the authority: `create`
 * stays the only constructor, and the new instance methods add and drop a
 * single document while every other document keeps its content, revision,
 * History and undo/redo stack. A refused registration is atomic: no document,
 * revision, stack or selection changes anywhere.
 */
import { describe, expect, it } from "vitest";

import { DocumentAuthority, type MoleculeDocument } from "../src/index.js";
import { expectValid, minimalDocument } from "./helpers.js";
import {
  commandFor,
  contentText,
  createAuthority,
  expectAccepted,
  makeDocument,
  sameContent,
  seed,
} from "./runtime/helpers.js";

function caret(position: number): { kind: "caret"; start: number; end: number } {
  return { kind: "caret", start: position, end: position };
}

function current(authority: DocumentAuthority, documentId: string): MoleculeDocument {
  const document = authority.getDocument(documentId);
  if (document === null) {
    throw new Error(`Document ${documentId} is missing`);
  }
  return document;
}

function documentA(): MoleculeDocument {
  return makeDocument({ documentId: "doc-a", residues: "ACGT" });
}

function documentB(): MoleculeDocument {
  return makeDocument({ documentId: "doc-b", residues: "AAAA" });
}

describe("authority: incremental registration", () => {
  it("keeps a committed document's undo stack when another document registers", () => {
    const a = documentA();
    const authority = createAuthority([seed(a)]);
    expectAccepted(
      authority.execute(
        commandFor(a, { kind: "insert", at: caret(4), residues: "GG" }, { transactionId: "tx-a1" }),
      ),
    );
    expect(authority.canUndo("doc-a")).toBe(true);

    const registered = authority.registerDocument(seed(documentB()));
    expect(registered.ok).toBe(true);
    if (registered.ok) {
      expect(registered.value.documentId).toBe("doc-b");
    }

    expect(authority.listDocumentIds()).toEqual(["doc-a", "doc-b"]);
    expect(authority.getDocument("doc-b")).not.toBeNull();
    expect(authority.getHistory("doc-b")).not.toBeNull();
    // The whole point: opening B never discarded A's committed edit.
    expect(authority.canUndo("doc-a")).toBe(true);
    const undone = expectAccepted(authority.undo("doc-a"));
    expect(undone.document.residues).toBe("ACGT");
    expect(sameContent(undone.document, a)).toBe(true);
  });

  it("refuses a duplicate document id without touching documents or undo stacks", () => {
    const a = documentA();
    const authority = createAuthority([seed(a)]);
    expectAccepted(
      authority.execute(
        commandFor(
          a,
          { kind: "insert", at: caret(4), residues: "GG" },
          { transactionId: "tx-dup" },
        ),
      ),
    );
    const before = contentText(current(authority, "doc-a"));

    const result = authority.registerDocument(seed(documentA()));
    if (result.ok) {
      throw new Error("Expected a duplicate-document refusal");
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain("authority.duplicate-document");
    expect(result.diagnostics.every((entry) => entry.path.startsWith("$.document"))).toBe(true);
    expect(authority.listDocumentIds()).toEqual(["doc-a"]);
    expect(contentText(current(authority, "doc-a"))).toBe(before);
    expect(authority.canUndo("doc-a")).toBe(true);
    expectAccepted(authority.undo("doc-a"));
    expect(authority.canUndo("doc-a")).toBe(false);
  });

  it("refuses a registration without touching another document's selection or revision", () => {
    const a = documentA();
    const authority = createAuthority([seed(a)]);
    expectAccepted(
      authority.execute(
        commandFor(
          a,
          { kind: "set-selection", spans: [{ kind: "range", start: 1, end: 3 }] },
          { transactionId: "tx-selection", surfaceId: "surface-map" },
        ),
      ),
    );
    const selectionBefore = authority.getSelection("doc-a", "surface-map");
    expect(selectionBefore.spans).toHaveLength(1);

    const result = authority.registerDocument(seed(documentA()));
    expect(result.ok).toBe(false);
    expect(authority.getSelection("doc-a", "surface-map")).toEqual(selectionBefore);
    expect(authority.getDocument("doc-a")?.revision).toBe(a.revision);
  });

  it("refuses an invalid document without mutating any map", () => {
    const a = documentA();
    const authority = createAuthority([seed(a)]);
    expectAccepted(
      authority.execute(
        commandFor(
          a,
          { kind: "insert", at: caret(4), residues: "GG" },
          { transactionId: "tx-bad-doc" },
        ),
      ),
    );
    const before = contentText(current(authority, "doc-a"));

    const invalid = {
      ...minimalDocument({ documentId: "doc-bad", residues: "!!!" }),
    } as unknown as MoleculeDocument;
    const result = authority.registerDocument({ document: invalid });
    if (result.ok) {
      throw new Error("Expected an invalid-document refusal");
    }
    expect(result.diagnostics.every((entry) => entry.path.startsWith("$.document"))).toBe(true);
    expect(authority.getDocument("doc-bad")).toBeNull();
    expect(authority.listDocumentIds()).toEqual(["doc-a"]);
    expect(contentText(current(authority, "doc-a"))).toBe(before);
    expect(authority.canUndo("doc-a")).toBe(true);
  });

  it("refuses a history that belongs to another document, atomically", () => {
    const a = documentA();
    const authority = createAuthority([seed(a)]);
    const history = authority.getHistory("doc-a");
    if (history === null) {
      throw new Error("Expected the seeded history");
    }

    const result = authority.registerDocument({ document: documentB(), history });
    if (result.ok) {
      throw new Error("Expected a history-document refusal");
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "authority.seed-history-document",
    );
    expect(authority.getDocument("doc-b")).toBeNull();
    expect(authority.listDocumentIds()).toEqual(["doc-a"]);
  });

  it("refuses a history whose snapshot differs from the seeded document", () => {
    const b = documentB();
    const authority = createAuthority([seed(b)]);
    expectAccepted(
      authority.execute(
        commandFor(
          b,
          { kind: "insert", at: caret(4), residues: "GG" },
          { transactionId: "tx-b-hist" },
        ),
      ),
    );
    // The current history now snapshots the edited document, not the original.
    const editedHistory = authority.getHistory("doc-b");
    if (editedHistory === null) {
      throw new Error("Expected the edited history");
    }
    expect(authority.removeDocument("doc-b")).toBe(true);

    const result = authority.registerDocument({ document: b, history: editedHistory });
    if (result.ok) {
      throw new Error("Expected a snapshot-mismatch refusal");
    }
    expect(result.diagnostics.map((entry) => entry.code)).toContain(
      "authority.seed-history-mismatch",
    );
    expect(authority.getDocument("doc-b")).toBeNull();
    expect(authority.listDocumentIds()).toEqual([]);
  });

  it("refuses an unparseable history rebased to $.history", () => {
    const authority = createAuthority([seed(documentA())]);
    const result = authority.registerDocument({
      document: documentB(),
      history: { schemaVersion: 1 } as never,
    });
    if (result.ok) {
      throw new Error("Expected an unparseable-history refusal");
    }
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics.every((entry) => entry.path.startsWith("$.history"))).toBe(true);
    expect(authority.getDocument("doc-b")).toBeNull();
    expect(authority.listDocumentIds()).toEqual(["doc-a"]);
  });

  it("keeps generated ids unique and reuses the authority clock and author", () => {
    const a = documentA();
    const authority = expectValid(
      DocumentAuthority.create([seed(a)], {
        authorityId: "auth-seq",
        now: () => "2026-02-01T00:00:00Z",
      }),
    );
    const registered = authority.registerDocument(seed(documentB()));
    if (!registered.ok) {
      throw new Error("Registration should succeed");
    }

    const historyB = authority.getHistory("doc-b");
    if (historyB === null) {
      throw new Error("Expected the registered history");
    }
    expect(historyB.events).toHaveLength(1);
    expect(historyB.events[0]?.author).toBe("SlapGene Core");
    expect(historyB.events[0]?.timestamp).toBe("2026-02-01T00:00:00Z");

    expectAccepted(
      authority.execute(
        commandFor(
          a,
          { kind: "insert", at: caret(4), residues: "GG" },
          { transactionId: "tx-seq" },
        ),
      ),
    );
    const historyA = authority.getHistory("doc-a");
    if (historyA === null) {
      throw new Error("Expected the first history");
    }
    expect(historyA.events[0]?.id).not.toBe(historyB.events[0]?.id);
    const allIds = [...historyA.events, ...historyB.events].map((event) => event.id);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it("enforces the checkpoint document cap on registration", () => {
    const authority = createAuthority([seed(documentA())]);
    for (let index = 0; index < 999; index += 1) {
      const result = authority.registerDocument(
        seed(makeDocument({ documentId: `doc-fill-${String(index)}`, residues: "ACGT" })),
      );
      if (!result.ok) {
        throw new Error(`Fill registration ${String(index)} failed`);
      }
    }
    expect(authority.listDocumentIds()).toHaveLength(1_000);

    const overflow = authority.registerDocument(
      seed(makeDocument({ documentId: "doc-overflow", residues: "ACGT" })),
    );
    if (overflow.ok) {
      throw new Error("Expected a too-many-documents refusal");
    }
    expect(overflow.diagnostics.map((entry) => entry.code)).toContain(
      "authority.too-many-documents",
    );
    expect(authority.getDocument("doc-overflow")).toBeNull();
  });

  it("removes one document once and leaves a sibling's undo stack untouched", () => {
    const a = documentA();
    const authority = createAuthority([seed(a), seed(documentB())]);
    expectAccepted(
      authority.execute(
        commandFor(a, { kind: "insert", at: caret(4), residues: "GG" }, { transactionId: "tx-rm" }),
      ),
    );
    expect(authority.canUndo("doc-a")).toBe(true);

    expect(authority.removeDocument("doc-b")).toBe(true);
    expect(authority.removeDocument("doc-b")).toBe(false);
    expect(authority.getDocument("doc-b")).toBeNull();
    expect(authority.getHistory("doc-b")).toBeNull();
    expect(authority.listDocumentIds()).toEqual(["doc-a"]);
    expect(authority.canUndo("doc-a")).toBe(true);
    const undone = expectAccepted(authority.undo("doc-a"));
    expect(sameContent(undone.document, a)).toBe(true);
    expect(authority.toCheckpoint().documents.map((entry) => entry.document.documentId)).toEqual([
      "doc-a",
    ]);
  });
});
