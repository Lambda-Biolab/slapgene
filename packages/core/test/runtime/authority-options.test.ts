import { describe, expect, it } from "vitest";

import {
  DocumentAuthority,
  validateHistoryGraph,
  type AuthoritySeed,
  type DocumentOperation,
  type MoleculeDocument,
} from "../../src/index.js";
import { at, cloneJson, expectIssue, expectValid } from "../helpers.js";
import {
  commandFor,
  createAuthority,
  expectAccepted,
  expectRejected,
  makeDocument,
  seed,
  testOptions,
} from "./helpers.js";
import { historyWithTransformCurrent } from "./history-build.js";

function caret(position: number): Record<string, unknown> {
  return { kind: "caret", start: position, end: position };
}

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

describe("authority: construction-time options", () => {
  const document = makeDocument({ residues: "ACGT" });

  it("rejects an unusable authority ID and author", () => {
    const badId = DocumentAuthority.create(
      [seed(document)],
      testOptions({ authorityId: "bad id" }),
    );
    expect(badId.ok).toBe(false);
    if (!badId.ok) {
      expectIssue(badId.diagnostics, "authority.invalid-authority-id");
    }

    const emptyId = DocumentAuthority.create([seed(document)], testOptions({ authorityId: "" }));
    expect(emptyId.ok).toBe(false);

    const badAuthor = DocumentAuthority.create(
      [seed(document)],
      testOptions({ author: 42 as unknown as string }),
    );
    expect(badAuthor.ok).toBe(false);
    if (!badAuthor.ok) {
      expectIssue(badAuthor.diagnostics, "authority.invalid-author");
    }
  });

  it("rejects a clock that throws or does not return a UTC timestamp", () => {
    const throwing = DocumentAuthority.create(
      [seed(document)],
      testOptions({
        now: () => {
          throw new Error("clock offline");
        },
      }),
    );
    expect(throwing.ok).toBe(false);
    if (!throwing.ok) {
      const issue = expectIssue(throwing.diagnostics, "authority.invalid-clock");
      expect(issue.message).toBe("now() must return a UTC timestamp");
    }

    const invalid = DocumentAuthority.create(
      [seed(document)],
      testOptions({ now: () => "not-a-timestamp" }),
    );
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      const issue = expectIssue(invalid.diagnostics, "authority.invalid-clock");
      expect(issue.message).toBe("now() must return a UTC ISO-8601 timestamp ending in Z");
    }
  });

  it("rejects a clock that changes while the root History is built", () => {
    let calls = 0;
    const result = DocumentAuthority.create(
      [seed(document)],
      testOptions({
        now: () => {
          calls += 1;
          return calls === 1 ? "2026-02-01T00:00:00Z" : "not-a-timestamp";
        },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.diagnostics.some((entry) => entry.path.startsWith("$.seeds[0].history"))).toBe(
        true,
      );
    }
  });

  it("rejects a non-function ID factory", () => {
    const result = DocumentAuthority.create(
      [seed(document)],
      testOptions({
        idFactory: 7 as unknown as (prefix: string) => string,
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expectIssue(result.diagnostics, "authority.invalid-id-factory");
    }
  });

  it("bounds the undo depth to safe integers between 1 and 10000", () => {
    for (const maxUndoDepth of [0, 1.5, 10_001]) {
      const result = DocumentAuthority.create([seed(document)], testOptions({ maxUndoDepth }));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expectIssue(result.diagnostics, "authority.invalid-undo-depth");
      }
    }
    expect(
      DocumentAuthority.create([seed(document)], testOptions({ maxUndoDepth: 10_000 })).ok,
    ).toBe(true);
  });

  it("creates with a generated authority ID, default clock and default author", () => {
    const authority = expectValid(DocumentAuthority.create([seed(document)]));

    expect(authority.authorityId).toMatch(/^authority-/u);
    const history = authority.getHistory(document.documentId);
    if (history === null) {
      throw new Error("Expected root history");
    }
    const root = at(history.events, 0);
    expect(root.operation.label).toBe("Initial");
    expect(root.author).toBe("SlapGene Core");
    expect(root.id).toMatch(/^authority-.+\.history\./u);
  });

  it("refuses an ID factory that produces an unstable ID", () => {
    expect(() =>
      DocumentAuthority.create([seed(document)], testOptions({ idFactory: () => "has space" })),
    ).toThrow(RangeError);
  });
});

describe("authority: seed validation", () => {
  it("rejects an invalid seed document and duplicate seeds", () => {
    const document = makeDocument({ residues: "ACGT" });
    const invalid = DocumentAuthority.create([seed({ ...document, residues: "!" })], testOptions());
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expectIssue(invalid.diagnostics, "document.invalid-residues");
    }

    const duplicate = DocumentAuthority.create([seed(document), seed(document)], testOptions());
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expectIssue(duplicate.diagnostics, "authority.duplicate-document");
    }
  });

  it("rejects seed History that cannot be parsed", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const history = authority.getHistory(document.documentId);
    if (history === null) {
      throw new Error("Expected root history");
    }
    const broken = cloneJson(history) as unknown as Record<string, unknown>;
    const firstEvent = at(broken["events"] as readonly Record<string, unknown>[], 0);
    firstEvent["parents"] = ["hist-missing"];

    const result = DocumentAuthority.create(
      [{ document, history: broken as unknown as typeof history }],
      testOptions(),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expectIssue(result.diagnostics, "history.unknown-parent");
    }
  });

  it("rejects seed History for another document or another snapshot", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const history = authority.getHistory(document.documentId);
    if (history === null) {
      throw new Error("Expected root history");
    }

    const otherDocument = makeDocument({ documentId: "doc-other" });
    const wrongDocument = DocumentAuthority.create(
      [{ document: otherDocument, history }],
      testOptions(),
    );
    expect(wrongDocument.ok).toBe(false);
    if (!wrongDocument.ok) {
      expectIssue(wrongDocument.diagnostics, "authority.seed-history-document");
    }

    const nextRevision = makeDocument({ revision: 1 });
    const wrongSnapshot = DocumentAuthority.create(
      [{ document: nextRevision, history }],
      testOptions(),
    );
    expect(wrongSnapshot.ok).toBe(false);
    if (!wrongSnapshot.ok) {
      expectIssue(wrongSnapshot.diagnostics, "authority.seed-history-mismatch");
    }
  });

  it("rejects seed History whose current event is not a snapshot", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const history = authority.getHistory(document.documentId);
    if (history === null) {
      throw new Error("Expected root history");
    }
    const transformHistory = historyWithTransformCurrent(document, history);
    expect(validateHistoryGraph(transformHistory)).toEqual([]);

    const result = DocumentAuthority.create(
      [{ document, history: transformHistory }],
      testOptions(),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expectIssue(result.diagnostics, "authority.seed-history-snapshot");
    }
  });

  it("refuses more seeded documents than the checkpoint supports", () => {
    const document = makeDocument();
    const seeds: readonly AuthoritySeed[] = Array.from({ length: 1_001 }, () => seed(document));
    const result = DocumentAuthority.create(seeds, testOptions());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expectIssue(result.diagnostics, "authority.too-many-documents");
    }
  });
});

describe("authority: command envelope refusals", () => {
  it("throws only when no usable envelope exists", () => {
    const authority = createAuthority([seed(makeDocument())]);

    expect(() => authority.execute(null)).toThrow(TypeError);
    expect(() => authority.execute([])).toThrow(TypeError);
    expect(() => authority.execute("command")).toThrow(TypeError);
    expect(() =>
      authority.execute({
        commandId: "cmd-1",
        transactionId: "tx-1",
        documentId: "bad id",
      }),
    ).toThrow(TypeError);
    expect(() =>
      authority.execute({
        commandId: 5,
        transactionId: "tx-1",
        documentId: "doc-minimal",
      }),
    ).toThrow(TypeError);
  });

  it("rejects a schema-invalid command that still has a usable envelope", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);

    const missingOperation = authority.execute({
      commandId: "cmd-1",
      transactionId: "tx-1",
      documentId: document.documentId,
    });
    expectRejected(missingOperation, "invalid");
    if (missingOperation.status === "rejected") {
      expect(missingOperation.currentRevision).toBeNull();
      expect(missingOperation.currentDocument).toBeNull();
    }

    const wrongScope = command(document, {
      kind: "insert",
      at: caret(4),
      residues: "A",
    });
    wrongScope["scope"] = "query";
    expectRejected(authority.execute(wrongScope), "invalid", "command.scope-mismatch");
    expect(authority.getDocument(document.documentId)).toEqual(document);
  });
});

describe("authority: undo and redo refusals", () => {
  it.each(["undo", "redo"] as const)(
    "keeps both stacks intact when %s cannot advance the revision",
    (action) => {
      const document = makeDocument({
        revision: Number.MAX_SAFE_INTEGER - (action === "undo" ? 1 : 2),
      });
      const authority = createAuthority([seed(document)]);
      const id = document.documentId;
      const edited = expectAccepted(
        authority.execute(command(document, { kind: "insert", at: caret(4), residues: "A" })),
      );
      const before = action === "redo" ? expectAccepted(authority.undo(id)) : edited;
      expect(before.document.revision).toBe(Number.MAX_SAFE_INTEGER);

      expectRejected(authority[action](id), "forbidden", "authority.revision-exhausted");
      expect(authority.getDocument(id)).toEqual(before.document);
      expect(authority.canUndo(id)).toBe(action === "undo");
      expect(authority.canRedo(id)).toBe(action === "redo");
    },
  );

  it("rejects unusable and unknown document IDs", () => {
    const authority = createAuthority([seed(makeDocument())]);

    expect(() => authority.undo("bad id")).toThrow(TypeError);
    expect(() => authority.redo("bad id")).toThrow(TypeError);

    const unknownUndo = authority.undo("doc-absent");
    expectRejected(unknownUndo, "forbidden", "authority.unknown-document");
    if (unknownUndo.status === "rejected") {
      expect(unknownUndo.currentDocument).toBeNull();
    }

    const unknownRedo = authority.redo("doc-absent");
    expectRejected(unknownRedo, "forbidden", "authority.unknown-document");
  });

  it("keeps at most maxUndoDepth undo steps", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)], { maxUndoDepth: 1 });

    const first = expectAccepted(
      authority.execute(command(document, { kind: "insert", at: caret(4), residues: "A" })),
    );
    const second = expectAccepted(
      authority.execute(command(first.document, { kind: "insert", at: caret(5), residues: "G" })),
    );
    expect(second.document.residues).toBe("ACGTAG");

    const undone = expectAccepted(authority.undo(document.documentId));
    expect(undone.document.residues).toBe(first.document.residues);
    expectRejected(authority.undo(document.documentId), "forbidden", "authority.undo-empty");

    const redone = expectAccepted(authority.redo(document.documentId));
    expect(redone.document.residues).toBe(second.document.residues);
  });
});

describe("authority: selection and revision boundaries", () => {
  it("clears selection state for one surface", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);

    expectAccepted(
      authority.execute(
        command(
          document,
          { kind: "set-selection", spans: [range(0, 2)] },
          {
            surfaceId: "surface-a",
          },
        ),
      ),
    );
    const cleared = expectAccepted(
      authority.execute(command(document, { kind: "clear-selection" }, { surfaceId: "surface-a" })),
    );

    expect(cleared.scope).toBe("selection");
    expect(authority.getSelection(document.documentId, "surface-a")).toEqual({
      documentId: document.documentId,
      surfaceId: "surface-a",
      spans: [],
      caret: null,
    });
  });

  it("refuses to commit past the maximum biological revision", () => {
    const document = makeDocument({ revision: Number.MAX_SAFE_INTEGER });
    const authority = createAuthority([seed(document)]);

    const result = expectRejected(
      authority.execute(command(document, { kind: "insert", at: caret(4), residues: "A" })),
      "forbidden",
      "authority.revision-exhausted",
    );
    if (result.status === "rejected") {
      expect(result.currentRevision).toBe(Number.MAX_SAFE_INTEGER);
    }
    expect(authority.getDocument(document.documentId)).toEqual(document);
    expect(authority.canUndo(document.documentId)).toBe(false);
  });

  it("refuses a commit when the ID factory cannot produce a unique event ID", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = expectValid(
      DocumentAuthority.create([seed(document)], testOptions({ idFactory: () => "constant-id" })),
    );

    const result = expectRejected(
      authority.execute(command(document, { kind: "insert", at: caret(4), residues: "A" })),
      "forbidden",
      "authority.history-commit",
    );
    if (result.status === "rejected") {
      expect(result.currentRevision).toBe(0);
    }
    expect(authority.getDocument(document.documentId)).toEqual(document);
  });

  it("rejects a commit whose resulting History is invalid", () => {
    const document = makeDocument({ residues: "ACGT" });
    let calls = 0;
    const authority = expectValid(
      DocumentAuthority.create(
        [seed(document)],
        testOptions({
          now: () => {
            calls += 1;
            return calls <= 2 ? "2026-02-01T00:00:00Z" : "not-a-timestamp";
          },
        }),
      ),
    );

    const result = expectRejected(
      authority.execute(command(document, { kind: "insert", at: caret(4), residues: "A" })),
      "invalid",
    );
    if (result.status === "rejected") {
      expect(result.currentRevision).toBeNull();
    }
    expect(authority.getDocument(document.documentId)).toEqual(document);
  });
});
