import { describe, expect, it } from "vitest";

import {
  parseAuthorityCheckpoint,
  restoreAuthorityCheckpoint,
  validateAuthorityCheckpoint,
  validateHistoryGraph,
  type DocumentOperation,
  type MoleculeDocument,
} from "../../src/index.js";
import { array, at, cloneJson, expectIssue, record } from "../helpers.js";
import {
  commandFor,
  createAuthority,
  expectAccepted,
  makeDocument,
  seed,
  testOptions,
} from "./helpers.js";
import { historyWithTransformCurrent } from "./history-build.js";

function caret(position: number): Record<string, unknown> {
  return { kind: "caret", start: position, end: position };
}

function command(
  document: MoleculeDocument,
  operation: Record<string, unknown>,
): Record<string, unknown> {
  return commandFor(document, operation as unknown as DocumentOperation);
}

describe("authority checkpoint: validation edge cases", () => {
  it("accepts a produced checkpoint and reports a corrupted one", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const checkpoint = authority.toCheckpoint();

    expect(validateAuthorityCheckpoint(checkpoint)).toEqual([]);

    const corrupted = cloneJson(checkpoint) as unknown as Record<string, unknown>;
    corrupted["schemaVersion"] = 1;
    expect(validateAuthorityCheckpoint(corrupted)).not.toEqual([]);
  });

  it("rejects a redo snapshot that belongs to another document", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    expectAccepted(
      authority.execute(command(document, { kind: "insert", at: caret(4), residues: "A" })),
    );
    expectAccepted(authority.undo(document.documentId));
    expect(authority.canRedo(document.documentId)).toBe(true);

    const checkpoint = cloneJson(authority.toCheckpoint()) as unknown as Record<string, unknown>;
    const entry = record(at(array(checkpoint["documents"]), 0));
    record(at(array(entry["redo"]), 0))["documentId"] = "doc-other";

    const parsed = parseAuthorityCheckpoint(checkpoint);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expectIssue(parsed.diagnostics, "authority.checkpoint-redo-document");
    }
  });

  it("rejects a checkpoint whose current History event has no snapshot", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const history = authority.getHistory(document.documentId);
    if (history === null) {
      throw new Error("Expected root history");
    }
    const transformHistory = historyWithTransformCurrent(document, history);
    expect(validateHistoryGraph(transformHistory)).toEqual([]);

    const checkpoint = {
      schemaVersion: 3,
      authorityId: "auth-test",
      sequence: 0,
      documents: [
        {
          document,
          history: transformHistory,
          undo: [],
          redo: [],
          managementUndo: [],
          managementRedo: [],
        },
      ],
      appliedTransactionIds: [],
    };
    const parsed = parseAuthorityCheckpoint(checkpoint);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expectIssue(parsed.diagnostics, "authority.checkpoint-current-not-snapshot");
    }
  });

  it("rejects restore options that cannot drive the authority", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const checkpoint = authority.toCheckpoint();

    const result = restoreAuthorityCheckpoint(checkpoint, testOptions({ maxUndoDepth: 0 }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expectIssue(result.diagnostics, "authority.invalid-undo-depth");
    }
  });
});
