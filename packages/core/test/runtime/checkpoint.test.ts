import { describe, expect, it } from "vitest";

import {
  DocumentAuthority,
  parseAuthorityCheckpoint,
  restoreAuthorityCheckpoint,
  type AuthorityCheckpoint,
  type DocumentOperation,
  type MoleculeDocument,
} from "../../src/index.js";
import { stableJson } from "../../src/runtime/stable-json.js";
import { array, at, cloneJson, expectIssue, expectValid, record } from "../helpers.js";
import {
  commandFor,
  contentText,
  createAuthority,
  expectAccepted,
  expectRejected,
  feature,
  fixtureDocument,
  makeDocument,
  sameContent,
  seed,
  testOptions,
} from "./helpers.js";

function caret(position: number): { kind: "caret"; start: number; end: number } {
  return { kind: "caret", start: position, end: position };
}

function range(start: number, end: number): { kind: "range"; start: number; end: number } {
  return { kind: "range", start, end };
}

function command(
  document: MoleculeDocument,
  operation: Record<string, unknown>,
  overrides: Parameters<typeof commandFor>[2] = {},
): Record<string, unknown> {
  return commandFor(document, operation as unknown as DocumentOperation, overrides);
}

describe("authority checkpoint: durable round-trip", () => {
  it("restores exact documents, History, undo and redo across JSON", () => {
    const linear = fixtureDocument("annotated-linear.document.json");
    const circular = fixtureDocument("annotated-circular.document.json");
    const authority = createAuthority([seed(linear), seed(circular)]);

    const linearEdit1 = expectAccepted(
      authority.execute(
        command(
          linear,
          { kind: "insert", at: caret(linear.residues.length), residues: "GG" },
          { transactionId: "tx-linear-1" },
        ),
      ),
    );
    const linearEdit2 = expectAccepted(
      authority.execute(
        command(
          linearEdit1.document,
          { kind: "add-feature", feature: feature("checkpoint-feature", 0, 3) },
          { transactionId: "tx-linear-2" },
        ),
      ),
    );
    expectAccepted(
      authority.execute(
        command(
          circular,
          { kind: "insert", at: caret(circular.residues.length), residues: "A" },
          { transactionId: "tx-circular-1" },
        ),
      ),
    );
    expectAccepted(
      authority.execute(
        command(
          linearEdit2.document,
          { kind: "set-selection", spans: [range(0, 5)] },
          { surfaceId: "surface-transient", transactionId: "tx-selection" },
        ),
      ),
    );
    const undone = expectAccepted(authority.undo(linear.documentId));
    expect(authority.canRedo(linear.documentId)).toBe(true);
    const initialContent = contentText(linear);
    const expectedRedoContent = contentText(linearEdit2.document);
    const expectedUndoContent = contentText(undone.document);

    const checkpoint = authority.toCheckpoint();
    const text = JSON.stringify(checkpoint);
    const parsed = expectValid(parseAuthorityCheckpoint(JSON.parse(text) as unknown));
    expect(stableJson(parsed)).toBe(stableJson(checkpoint));

    const restored = expectValid(
      restoreAuthorityCheckpoint(JSON.parse(text) as unknown, testOptions()),
    );
    expect(restored.listDocumentIds()).toEqual([linear.documentId, circular.documentId]);
    expect(stableJson(restored.getDocument(linear.documentId))).toBe(
      stableJson(authority.getDocument(linear.documentId)),
    );
    expect(stableJson(restored.getDocument(circular.documentId))).toBe(
      stableJson(authority.getDocument(circular.documentId)),
    );
    expect(stableJson(restored.getHistory(linear.documentId))).toBe(
      stableJson(authority.getHistory(linear.documentId)),
    );
    expect(stableJson(restored.getHistory(circular.documentId))).toBe(
      stableJson(authority.getHistory(circular.documentId)),
    );
    expect(restored.canUndo(linear.documentId)).toBe(true);
    expect(restored.canRedo(linear.documentId)).toBe(true);

    // Selection is transient runtime state and is intentionally not durable.
    expect(restored.getSelection(linear.documentId, "surface-transient")).toEqual({
      documentId: linear.documentId,
      surfaceId: "surface-transient",
      spans: [],
      caret: null,
    });

    const redone = expectAccepted(restored.redo(linear.documentId));
    expect(contentText(redone.document)).toBe(expectedRedoContent);

    const undoneAgain = expectAccepted(restored.undo(linear.documentId));
    expect(contentText(undoneAgain.document)).toBe(expectedUndoContent);
    const undoneOnce = expectAccepted(restored.undo(linear.documentId));
    expect(contentText(undoneOnce.document)).toBe(initialContent);

    expectRejected(
      restored.execute(
        command(
          undoneOnce.document,
          { kind: "insert", at: caret(undoneOnce.document.residues.length), residues: "A" },
          { transactionId: "tx-linear-1" },
        ),
      ),
      "forbidden",
      "authority.replayed-transaction",
    );
  });

  it("continues with fresh IDs and validating History after restore", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    expectAccepted(
      authority.execute(
        command(
          document,
          { kind: "insert", at: caret(4), residues: "GG" },
          { transactionId: "tx-before" },
        ),
      ),
    );
    const checkpointText = JSON.stringify(authority.toCheckpoint());
    const restored = expectValid(
      restoreAuthorityCheckpoint(JSON.parse(checkpointText) as unknown, testOptions()),
    );

    const current = restored.getDocument(document.documentId);
    if (current === null) {
      throw new Error("Expected restored document");
    }
    const result = expectAccepted(
      restored.execute(
        command(
          current,
          { kind: "add-feature", feature: feature("after-restore", 0, 2) },
          { transactionId: "tx-after" },
        ),
      ),
    );
    expect(result.document.features.map((item) => item.id)).toEqual(["after-restore"]);
    const history = restored.getHistory(document.documentId);
    if (history === null) {
      throw new Error("Expected history");
    }
    expect(history.events).toHaveLength(3);
    expect(new Set(history.events.map((event) => event.id)).size).toBe(3);
  });
});

describe("authority checkpoint: corruption rejection", () => {
  function checkpointWithMutation(): Record<string, unknown> {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    expectAccepted(
      authority.execute(
        command(
          document,
          { kind: "insert", at: caret(4), residues: "A" },
          { transactionId: "tx-checkpoint" },
        ),
      ),
    );
    return cloneJson(authority.toCheckpoint());
  }

  it("rejects an unsupported checkpoint schema version, including v1 and v2 without migration", () => {
    for (const version of [1, 2]) {
      const checkpoint = checkpointWithMutation();
      checkpoint["schemaVersion"] = version;
      const parsed = parseAuthorityCheckpoint(checkpoint);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expectIssue(parsed.diagnostics, "schema.unsupported-version");
      }
      expect(restoreAuthorityCheckpoint(checkpoint).ok).toBe(false);
    }
  });

  it("rejects duplicate replay IDs, mismatched history and mismatched current state", () => {
    const duplicate = checkpointWithMutation();
    const transactionId = at(array(duplicate["appliedTransactionIds"]) as readonly unknown[], 0);
    duplicate["appliedTransactionIds"] = [transactionId, transactionId];
    const duplicateParsed = parseAuthorityCheckpoint(duplicate);
    expect(duplicateParsed.ok).toBe(false);
    if (!duplicateParsed.ok) {
      expectIssue(duplicateParsed.diagnostics, "authority.checkpoint-duplicate-transaction");
    }

    const historyMismatch = checkpointWithMutation();
    const historyRecord = record(record(at(array(historyMismatch["documents"]), 0))["history"]);
    historyRecord["documentId"] = "doc-other";
    const historyParsed = parseAuthorityCheckpoint(historyMismatch);
    expect(historyParsed.ok).toBe(false);
    if (!historyParsed.ok) {
      expectIssue(historyParsed.diagnostics, "authority.checkpoint-history-document");
    }

    const currentMismatch = checkpointWithMutation();
    const documentRecord = record(record(at(array(currentMismatch["documents"]), 0))["document"]);
    documentRecord["residues"] = "TGCA";
    const currentParsed = parseAuthorityCheckpoint(currentMismatch);
    expect(currentParsed.ok).toBe(false);
    if (!currentParsed.ok) {
      expectIssue(currentParsed.diagnostics, "authority.checkpoint-current-mismatch");
    }
  });

  it("rejects an undo snapshot from another document and an invalid nested document", () => {
    const wrongUndo = checkpointWithMutation();
    const undo = array(record(at(array(wrongUndo["documents"]), 0))["undo"]);
    record(at(undo, 0))["documentId"] = "doc-other";
    const undoParsed = parseAuthorityCheckpoint(wrongUndo);
    expect(undoParsed.ok).toBe(false);
    if (!undoParsed.ok) {
      expectIssue(undoParsed.diagnostics, "authority.checkpoint-undo-document");
    }

    const invalidDocument = checkpointWithMutation();
    const documentRecord = record(record(at(array(invalidDocument["documents"]), 0))["document"]);
    documentRecord["residues"] = "!";
    const invalidParsed = parseAuthorityCheckpoint(invalidDocument);
    expect(invalidParsed.ok).toBe(false);
    if (!invalidParsed.ok) {
      expectIssue(invalidParsed.diagnostics, "document.invalid-residues");
    }
  });

  it("rejects cyclic input and an invalid History graph before schema parsing", () => {
    const cyclic = checkpointWithMutation();
    const documentRecord = record(record(at(array(cyclic["documents"]), 0))["document"]);
    const loop: Record<string, unknown> = {};
    loop["self"] = loop;
    documentRecord["metadata"] = loop;
    const cyclicResult = restoreAuthorityCheckpoint(cyclic);
    expect(cyclicResult.ok).toBe(false);
    if (!cyclicResult.ok) {
      expectIssue(cyclicResult.diagnostics, "json.cycle");
    }

    const brokenHistory = checkpointWithMutation();
    const historyRecord = record(record(at(array(brokenHistory["documents"]), 0))["history"]);
    record(at(array(historyRecord["events"]), 1))["parents"] = ["hist-missing"];
    const brokenParsed = parseAuthorityCheckpoint(brokenHistory);
    expect(brokenParsed.ok).toBe(false);
    if (!brokenParsed.ok) {
      expectIssue(brokenParsed.diagnostics, "history.unknown-parent");
    }
  });

  it("rejects a checkpoint document that is not the current History snapshot", () => {
    const checkpoint = checkpointWithMutation();
    const recordEntry = record(at(array(checkpoint["documents"]), 0));
    const document = record(recordEntry["document"]);
    document["revision"] = 0;
    const parsed = parseAuthorityCheckpoint(checkpoint);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(
        parsed.diagnostics.some(
          (entry) =>
            entry.code === "authority.checkpoint-current-mismatch" ||
            entry.code === "history.output-revision-mismatch",
        ),
      ).toBe(true);
    }
  });

  it("validates untrusted input through the public static restore path", () => {
    const duplicateTransaction = checkpointWithMutation();
    duplicateTransaction["appliedTransactionIds"] = ["dup-transaction", "dup-transaction"];
    const duplicateTransactionResult = DocumentAuthority.restoreFromCheckpoint(
      duplicateTransaction,
      testOptions(),
    );
    expect(duplicateTransactionResult.ok).toBe(false);
    if (!duplicateTransactionResult.ok) {
      expectIssue(
        duplicateTransactionResult.diagnostics,
        "authority.checkpoint-duplicate-transaction",
      );
    }

    const duplicateDocument = checkpointWithMutation();
    const records = array(duplicateDocument["documents"]);
    records.push(cloneJson(at(records, 0)));
    const duplicateDocumentResult = DocumentAuthority.restoreFromCheckpoint(
      duplicateDocument,
      testOptions(),
    );
    expect(duplicateDocumentResult.ok).toBe(false);
    if (!duplicateDocumentResult.ok) {
      expectIssue(duplicateDocumentResult.diagnostics, "authority.checkpoint-duplicate-document");
    }

    const invalidDocument = checkpointWithMutation();
    const invalidDocumentRecord = record(
      record(at(array(invalidDocument["documents"]), 0))["document"],
    );
    invalidDocumentRecord["residues"] = "!";
    const invalidDocumentResult = DocumentAuthority.restoreFromCheckpoint(
      invalidDocument,
      testOptions(),
    );
    expect(invalidDocumentResult.ok).toBe(false);
    if (!invalidDocumentResult.ok) {
      expectIssue(invalidDocumentResult.diagnostics, "document.invalid-residues");
    }

    const brokenHistory = checkpointWithMutation();
    const brokenHistoryRecord = record(record(at(array(brokenHistory["documents"]), 0))["history"]);
    record(at(array(brokenHistoryRecord["events"]), 1))["parents"] = ["missing"];
    const brokenHistoryResult = DocumentAuthority.restoreFromCheckpoint(
      brokenHistory,
      testOptions(),
    );
    expect(brokenHistoryResult.ok).toBe(false);
    if (!brokenHistoryResult.ok) {
      expectIssue(brokenHistoryResult.diagnostics, "history.unknown-parent");
    }

    const valid = checkpointWithMutation();
    const restored = expectValid(
      DocumentAuthority.restoreFromCheckpoint(
        valid as unknown as AuthorityCheckpoint,
        testOptions(),
      ),
    );
    const document = restored.getDocument("doc-minimal");
    expect(document).not.toBeNull();
    if (document !== null) {
      expect(Object.isFrozen(document)).toBe(true);
    }
  });
});

describe("authority checkpoint: exact type shape", () => {
  it("round-trips the typed checkpoint value", () => {
    const document = makeDocument({ residues: "ACGT" });
    const authority = createAuthority([seed(document)]);
    const checkpoint: AuthorityCheckpoint = authority.toCheckpoint();
    expect(checkpoint.schemaVersion).toBe(3);
    const parsed = expectValid(
      parseAuthorityCheckpoint(JSON.parse(JSON.stringify(checkpoint)) as unknown),
    );
    expect(parsed.authorityId).toBe(authority.authorityId);
    expect(parsed.documents).toHaveLength(1);
    expect(sameContent(at(parsed.documents, 0).document, document)).toBe(true);
  });
});
