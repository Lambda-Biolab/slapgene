import { describe, expect, it } from "vitest";

import { parseTransactionResult, validateTransactionResult } from "../src/index.js";
import { cloneJson, expectIssue, expectValid, fixtureRecord, record } from "./helpers.js";

function revisionSixDocument(): Record<string, unknown> {
  const document = cloneJson(fixtureRecord("annotated-linear.document.json"));
  document["revision"] = 6;
  document["residues"] = `${String(document["residues"])}GG`;
  return document;
}

function acceptedResult(): Record<string, unknown> {
  return {
    status: "accepted",
    schemaVersion: 1,
    commandId: "cmd-compound-1",
    transactionId: "tx-compound-1",
    documentId: "doc-annotated-linear",
    scope: "mutation",
    baseRevision: 5,
    revision: 6,
    document: revisionSixDocument(),
    historyEventId: "hist-new",
    provenanceRefs: ["prov-2"],
    diagnostics: [],
  };
}

function linearFiveDocument(): Record<string, unknown> {
  return cloneJson(fixtureRecord("annotated-linear.document.json"));
}

function nonMutationResult(scope: "query" | "selection"): Record<string, unknown> {
  return {
    ...acceptedResult(),
    scope,
    revision: 5,
    document: linearFiveDocument(),
    historyEventId: null,
    provenanceRefs: [],
  };
}

function invalidRejection(): Record<string, unknown> {
  return {
    status: "rejected",
    schemaVersion: 1,
    commandId: "cmd-compound-1",
    transactionId: "tx-compound-1",
    documentId: "doc-annotated-linear",
    reason: "invalid",
    diagnostics: [
      {
        code: "command.feature-not-found",
        path: "$.operation.featureId",
        message: "Feature does not exist",
        severity: "error",
      },
    ],
    currentRevision: null,
    currentDocument: null,
  };
}

function staleResult(): Record<string, unknown> {
  return {
    status: "rejected",
    schemaVersion: 1,
    commandId: "cmd-compound-1",
    transactionId: "tx-compound-1",
    documentId: "doc-annotated-linear",
    reason: "stale",
    diagnostics: [
      {
        code: "transaction.stale",
        path: "$.baseRevision",
        message: "Command revision 5 is stale; current revision is 6",
        severity: "error",
      },
    ],
    currentRevision: 6,
    currentDocument: revisionSixDocument(),
  };
}

describe("TransactionResult", () => {
  it("parses an accepted result with the complete canonical document", () => {
    const result = expectValid(parseTransactionResult(acceptedResult()));
    expect(result.status).toBe("accepted");
    if (result.status === "accepted") {
      expect(result.document.revision).toBe(6);
      expect(result.revision).toBe(result.baseRevision + 1);
      expect(result.historyEventId).toBe("hist-new");
      expect(result.document.residues.endsWith("GG")).toBe(true);
    }
  });

  it("round-trips an accepted result through JSON", () => {
    const result = expectValid(parseTransactionResult(acceptedResult()));
    const text = JSON.stringify(result);
    const reparsed = expectValid(parseTransactionResult(JSON.parse(text) as unknown));
    expect(reparsed).toEqual(result);
    expect(JSON.stringify(reparsed)).toBe(text);
  });

  it("requires exactly one biological revision step per accepted mutation", () => {
    const fixture = acceptedResult();
    const document = revisionSixDocument();
    document["revision"] = 7;
    fixture["revision"] = 7;
    fixture["document"] = document;
    expectIssue(validateTransactionResult(fixture), "transaction.revision-step");
  });

  it("accepts query and selection transactions without advancing the biological revision", () => {
    for (const scope of ["query", "selection"] as const) {
      const result = expectValid(parseTransactionResult(nonMutationResult(scope)));
      expect(result.status).toBe("accepted");
      if (result.status === "accepted") {
        expect(result.revision).toBe(result.baseRevision);
        expect(result.historyEventId).toBeNull();
      }
    }
  });

  it("requires an accepted mutation to create a history event", () => {
    const withoutHistory = acceptedResult();
    withoutHistory["historyEventId"] = null;
    expectIssue(validateTransactionResult(withoutHistory), "transaction.mutation-without-history");
  });

  it("rejects non-mutation results that advance revision or create history", () => {
    const advanced = nonMutationResult("query");
    advanced["revision"] = 6;
    const advancedDocument = linearFiveDocument();
    advancedDocument["revision"] = 6;
    advanced["document"] = advancedDocument;
    expectIssue(validateTransactionResult(advanced), "transaction.non-mutation-revision");

    const withHistory = nonMutationResult("selection");
    withHistory["historyEventId"] = "hist-selection";
    expectIssue(validateTransactionResult(withHistory), "transaction.non-mutation-history");
  });

  it("requires the accepted document to match the transaction identity and revision", () => {
    const wrongId = acceptedResult();
    const wrongIdDocument = revisionSixDocument();
    wrongIdDocument["documentId"] = "doc-other";
    wrongId["document"] = wrongIdDocument;
    expectIssue(validateTransactionResult(wrongId), "transaction.document-id-mismatch");

    const wrongRevision = acceptedResult();
    const revisionDocument = revisionSixDocument();
    revisionDocument["revision"] = 7;
    wrongRevision["document"] = revisionDocument;
    expectIssue(validateTransactionResult(wrongRevision), "transaction.revision-mismatch");
  });

  it("rejects duplicate provenance references", () => {
    const fixture = acceptedResult();
    fixture["provenanceRefs"] = ["prov-2", "prov-2"];
    expectIssue(validateTransactionResult(fixture), "transaction.duplicate-provenance-ref");
  });

  it("carries the current authoritative document for stale rejections", () => {
    const result = expectValid(parseTransactionResult(staleResult()));
    expect(result.status).toBe("rejected");
    if (result.status === "rejected") {
      expect(result.currentRevision).toBe(6);
      expect(result.currentDocument?.revision).toBe(6);
    }

    const withoutState = staleResult();
    withoutState["currentDocument"] = null;
    withoutState["currentRevision"] = null;
    expectIssue(validateTransactionResult(withoutState), "transaction.stale-without-state");
  });

  it("does not mutate the rejected input value", () => {
    const input = staleResult();
    const before = JSON.stringify(input);
    expectValid(parseTransactionResult(input));
    expect(JSON.stringify(input)).toBe(before);
  });

  it("accepts an invalid rejection without a document and requires an error diagnostic", () => {
    const invalid = {
      status: "rejected",
      schemaVersion: 1,
      commandId: "cmd-compound-1",
      transactionId: "tx-compound-1",
      documentId: "doc-annotated-linear",
      reason: "invalid",
      diagnostics: [
        {
          code: "command.feature-not-found",
          path: "$.operation.featureId",
          message: "Feature does not exist",
          severity: "error",
        },
      ],
      currentRevision: null,
      currentDocument: null,
    };
    expect(expectValid(parseTransactionResult(invalid)).status).toBe("rejected");

    const warningOnly = cloneJson(invalid);
    record(warningOnly)["diagnostics"] = [
      {
        code: "transaction.notice",
        path: "$",
        message: "Only a warning",
        severity: "warning",
      },
    ];
    expectIssue(validateTransactionResult(warningOnly), "transaction.rejection-without-error");
  });

  it("rejects a rejected result with only one side of the current state", () => {
    const documentOnly = invalidRejection();
    documentOnly["currentDocument"] = linearFiveDocument();
    expectIssue(validateTransactionResult(documentOnly), "transaction.partial-current-state");

    const revisionOnly = invalidRejection();
    revisionOnly["currentRevision"] = 5;
    expectIssue(validateTransactionResult(revisionOnly), "transaction.partial-current-state");
  });

  it("rejects a future result schema version", () => {
    const future = acceptedResult();
    future["schemaVersion"] = 2;
    expectIssue(validateTransactionResult(future), "schema.unsupported-version");
  });
});
