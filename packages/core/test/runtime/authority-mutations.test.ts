import { describe, expect, it } from "vitest";

import type { DocumentAuthority, DocumentOperation, MoleculeDocument } from "../../src/index.js";
import { at } from "../helpers.js";
import {
  commandFor,
  createAuthority,
  expectAccepted,
  feature,
  makeDocument,
  seed,
  translation,
} from "./helpers.js";

function range(start: number, end: number): Record<string, unknown> {
  return { kind: "range", start, end };
}

function command(
  document: MoleculeDocument,
  operation: Record<string, unknown>,
  overrides: Parameters<typeof commandFor>[2] = {},
): Record<string, unknown> {
  return commandFor(document, operation as unknown as DocumentOperation, overrides);
}

function lastEvent(authority: DocumentAuthority, documentId: string) {
  const history = authority.getHistory(documentId);
  if (history === null) {
    throw new Error("Expected history");
  }
  return at(history.events, history.events.length - 1);
}

describe("authority: sequence edit History labels", () => {
  it("records delete, replace and reverse-complement labels with their operation parameters", () => {
    const document = makeDocument({ residues: "AAAACCCC" });
    const authority = createAuthority([seed(document)]);

    const deleted = expectAccepted(
      authority.execute(
        command(document, { kind: "delete", span: range(1, 3) }, { transactionId: "tx-del" }),
      ),
    );
    expect(deleted.document.residues).toBe("AACCCC");
    const deleteEvent = lastEvent(authority, document.documentId);
    expect(deleteEvent.operation.label).toBe("Delete 2 bp at 1");
    expect(deleteEvent.operation.parameters).toEqual({
      operation: { kind: "delete", span: { kind: "range", start: 1, end: 3 } },
    });

    const replaced = expectAccepted(
      authority.execute(
        command(
          deleted.document,
          { kind: "replace", span: range(2, 4), residues: "GG" },
          { transactionId: "tx-rep" },
        ),
      ),
    );
    expect(replaced.document.residues).toBe("AAGGCC");
    expect(lastEvent(authority, document.documentId).operation.label).toBe(
      "Replace 2 bp with 2 bp at 2",
    );

    const whole = expectAccepted(
      authority.execute(
        command(
          replaced.document,
          { kind: "reverse-complement", target: { kind: "whole" } },
          { transactionId: "tx-rc-whole" },
        ),
      ),
    );
    expect(whole.document.residues).toBe("GGCCTT");
    expect(lastEvent(authority, document.documentId).operation.label).toBe(
      "Reverse complement whole molecule",
    );

    const targeted = expectAccepted(
      authority.execute(
        command(
          whole.document,
          {
            kind: "reverse-complement",
            target: { kind: "range", span: range(0, 2) },
          },
          { transactionId: "tx-rc-range" },
        ),
      ),
    );
    expect(targeted.document.residues).toBe("CCCCTT");
    expect(lastEvent(authority, document.documentId).operation.label).toBe(
      "Reverse complement 0-2",
    );
  });

  it("carries annotation diagnostics as accepted warnings", () => {
    const document = makeDocument({
      residues: "AAAACCCC",
      translations: [translation("t", 0, 6)],
    });
    const authority = createAuthority([seed(document)]);

    const result = expectAccepted(
      authority.execute(command(document, { kind: "delete", span: range(1, 3) })),
    );
    expect(result.document.translations).toEqual([]);
    expect(result.diagnostics.map((entry) => entry.code)).toContain("editing.translation-dropped");
    expect(result.diagnostics.every((entry) => entry.severity === "warning")).toBe(true);
  });
});

describe("authority: annotation History labels", () => {
  it("labels feature add, update and remove commands individually", () => {
    const document = makeDocument({
      residues: "A".repeat(20),
      features: [feature("f1", 0, 2)],
    });
    const authority = createAuthority([seed(document)]);

    const added = expectAccepted(
      authority.execute(
        command(document, {
          kind: "add-feature",
          feature: feature("id-only", 2, 4, { name: "" }),
        }),
      ),
    );
    expect(lastEvent(authority, document.documentId).operation.label).toBe("Add feature id-only");

    const updated = expectAccepted(
      authority.execute(
        command(added.document, {
          kind: "update-feature",
          featureId: "f1",
          feature: feature("f1", 0, 3, { name: "" }),
        }),
      ),
    );
    expect(lastEvent(authority, document.documentId).operation.label).toBe("Update feature f1");

    expectAccepted(
      authority.execute(
        command(updated.document, { kind: "remove-feature", featureId: "id-only" }),
      ),
    );
    expect(lastEvent(authority, document.documentId).operation.label).toBe(
      "Remove feature id-only",
    );
  });

  it("adds, updates and removes a translation with exact History labels", () => {
    const document = makeDocument({
      residues: "A".repeat(12),
      translations: [],
    });
    const authority = createAuthority([seed(document)]);

    const added = expectAccepted(
      authority.execute(
        command(document, { kind: "add-translation", translation: translation("t1", 0, 6) }),
      ),
    );
    expect(added.document.translations.map((item) => item.id)).toEqual(["t1"]);
    expect(lastEvent(authority, document.documentId).operation.label).toBe("Add translation t1");

    const updated = expectAccepted(
      authority.execute(
        command(added.document, {
          kind: "update-translation",
          translationId: "t1",
          translation: translation("t1", 0, 6, { notes: "edited" }),
        }),
      ),
    );
    expect(at(updated.document.translations, 0).notes).toBe("edited");
    expect(lastEvent(authority, document.documentId).operation.label).toBe("Update translation t1");

    const removed = expectAccepted(
      authority.execute(
        command(updated.document, {
          kind: "remove-translation",
          translationId: "t1",
        }),
      ),
    );
    expect(removed.document.translations).toEqual([]);
    expect(lastEvent(authority, document.documentId).operation.label).toBe("Remove translation t1");
  });

  it("caps a History label at 1024 characters", () => {
    const document = makeDocument({ residues: "A".repeat(10) });
    const authority = createAuthority([seed(document)]);

    expectAccepted(
      authority.execute(
        command(document, {
          kind: "add-feature",
          feature: feature("long", 0, 2, { name: "x".repeat(1_024) }),
        }),
      ),
    );
    expect(lastEvent(authority, document.documentId).operation.label).toHaveLength(1_024);
  });
});
