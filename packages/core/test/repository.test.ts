import { describe, expect, it } from "vitest";

import {
  computeDirtyState,
  parseLoadResult,
  parseMoleculeDocument,
  parseRepositoryCapabilities,
  parseSaveRequest,
  parseSaveResult,
  validateLoadResult,
  validateRepositoryCapabilities,
  validateSaveRequest,
  validateSaveResult,
} from "../src/index.js";
import {
  array,
  at,
  cloneJson,
  expectIssue,
  expectValid,
  fixtureRecord,
  record,
} from "./helpers.js";

function linearDocument(): Record<string, unknown> {
  return cloneJson(fixtureRecord("annotated-linear.document.json"));
}

function historyGraph(): Record<string, unknown> {
  return cloneJson(fixtureRecord("history-graph.json"));
}

function canonicalHistoryGraph(): Record<string, unknown> {
  const document = linearDocument();
  return {
    schemaVersion: 2,
    documentId: document["documentId"],
    states: [
      {
        kind: "snapshot",
        availability: "available",
        stateId: "state-current",
        sourceId: "source-current",
        documentId: document["documentId"],
        revision: document["revision"],
        document,
      },
    ],
    events: [
      {
        id: "event-current",
        branchId: "branch-main",
        parents: [],
        children: [],
        operation: {
          operationId: "operation-root",
          label: "Initial",
          parameters: {},
          execution: { kind: "root" },
        },
        author: null,
        timestamp: null,
        revision: document["revision"],
        inputs: [],
        outputStateIds: ["state-current"],
        legacyBlocks: [],
      },
    ],
    branches: [
      {
        id: "branch-main",
        name: "main",
        headEventId: "event-current",
        createdAt: null,
      },
    ],
    currentBranchId: "branch-main",
    currentEventId: "event-current",
    currentStateId: "state-current",
  };
}

function capabilities(): Record<string, unknown> {
  return {
    formatId: "snapgene-dna",
    formatVersion: "1.0",
    preserves: ["feature-ids", "primer-ids", "qualifiers", "history"],
    omissions: [
      {
        feature: "translation-ids",
        reason: "SnapGene DNA blocks do not persist translation IDs",
      },
      {
        feature: "unknown-metadata",
        reason: "This test format cannot persist arbitrary metadata",
      },
      {
        feature: "methylation",
        reason: "This test format cannot persist methylation flags",
      },
      {
        feature: "provenance",
        reason: "This test format cannot persist provenance records",
      },
      {
        feature: "edit-markers",
        reason: "This test format cannot persist edit markers",
      },
      {
        feature: "primer-preparation-metadata",
        reason: "This test format cannot persist primer preparation metadata",
      },
    ],
  };
}

function saveRequest(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    baseRevision: 5,
    document: linearDocument(),
    history: historyGraph(),
  };
}

const HISTORY_FINGERPRINT = "a".repeat(64);

function savedResult(): Record<string, unknown> {
  return {
    status: "saved",
    schemaVersion: 1,
    documentId: "doc-annotated-linear",
    revision: 5,
    savePoint: {
      documentId: "doc-annotated-linear",
      revision: 5,
      historyFingerprint: HISTORY_FINGERPRINT,
      savedAt: "2026-01-03T00:00:00Z",
      formatId: "snapgene-dna",
    },
    diagnostics: [],
  };
}

function loadedResult(): Record<string, unknown> {
  return {
    status: "loaded",
    schemaVersion: 1,
    document: linearDocument(),
    history: historyGraph(),
    savePoint: {
      documentId: "doc-annotated-linear",
      revision: 5,
      historyFingerprint: HISTORY_FINGERPRINT,
      savedAt: "2026-01-03T00:00:00Z",
      formatId: "snapgene-dna",
    },
    diagnostics: [],
  };
}

describe("DocumentRepository contract", () => {
  it("declares preservation and explicit omissions without conflicts", () => {
    const parsed = expectValid(parseRepositoryCapabilities(capabilities()));
    expect(parsed.preserves).toContain("primer-ids");
    expect(at(parsed.omissions, 0).feature).toBe("translation-ids");

    const conflict = capabilities();
    conflict["preserves"] = ["translation-ids"];
    expectIssue(
      validateRepositoryCapabilities(conflict),
      "repository.omission-conflicts-with-preservation",
    );

    const duplicate = capabilities();
    duplicate["preserves"] = ["feature-ids", "feature-ids"];
    expectIssue(validateRepositoryCapabilities(duplicate), "repository.duplicate-preservation");

    const incomplete = capabilities();
    incomplete["omissions"] = [
      {
        feature: "translation-ids",
        reason: "SnapGene DNA blocks do not persist translation IDs",
      },
    ];
    expectIssue(validateRepositoryCapabilities(incomplete), "repository.undocumented-capability");
  });

  it("parses a save request whose document and history revisions agree", () => {
    const request = expectValid(parseSaveRequest(saveRequest()));
    expect(request.document.documentId).toBe(request.history?.documentId);
    expect(request.baseRevision).toBe(5);
  });

  it("accepts an additive v2 graph at the repository save and load boundary", () => {
    const request = saveRequest();
    request["history"] = canonicalHistoryGraph();
    const parsedRequest = expectValid(parseSaveRequest(request));
    expect(parsedRequest.history?.schemaVersion).toBe(2);

    const result = loadedResult();
    result["history"] = canonicalHistoryGraph();
    const parsedResult = expectValid(parseLoadResult(result));
    expect(parsedResult.status).toBe("loaded");
    if (parsedResult.status === "loaded") {
      expect(parsedResult.history?.schemaVersion).toBe(2);
    }
  });

  it("rejects a v2 graph whose current event revision disagrees with its document", () => {
    const request = saveRequest();
    const history = canonicalHistoryGraph();
    record(at(array(history["events"]), 0))["revision"] = 4;
    request["history"] = history;

    expectIssue(validateSaveRequest(request), "repository.save-history-revision-mismatch");
  });

  it("rejects save and load results whose selected current snapshot differs from the document", () => {
    const request = saveRequest();
    const history = canonicalHistoryGraph();
    const states = array(history["states"]);
    const state = record(at(states, 0));
    const snapshot = record(state["document"]);
    snapshot["name"] = "different annotation-bearing document";
    request["history"] = history;
    expectIssue(validateSaveRequest(request), "repository.current-history-snapshot-mismatch");

    const result = loadedResult();
    result["history"] = canonicalHistoryGraph();
    const loadedHistory = record(result["history"]);
    const loadedStates = array(loadedHistory["states"]);
    record(record(at(loadedStates, 0))["document"])["name"] = "different loaded snapshot";
    expectIssue(validateLoadResult(result), "repository.current-history-snapshot-mismatch");
  });

  it("applies v2 resource bounds before repository schema traversal on save and load", () => {
    let nested: Record<string, unknown> = {};
    for (let depth = 0; depth < 66; depth += 1) nested = { next: nested };
    const request = saveRequest();
    const history = canonicalHistoryGraph();
    const event = record(at(array(history["events"]), 0));
    record(event["operation"])["parameters"] = { nested };
    request["history"] = history;
    expectIssue(validateSaveRequest(request), "json.too-deep");

    const result = loadedResult();
    result["history"] = history;
    expectIssue(validateLoadResult(result), "json.too-deep");
  });

  it("rejects a transform-only current history state without an available snapshot", () => {
    const history = historyGraph();
    history["currentBranchId"] = "branch-alt";
    history["currentEventId"] = "hist-alt-insert";
    history["currentStateId"] = "state-alt-transform";
    const document = linearDocument();
    document["revision"] = 6;

    const request = saveRequest();
    request["document"] = document;
    request["baseRevision"] = 6;
    request["history"] = history;
    expectIssue(validateSaveRequest(request), "repository.current-history-snapshot-unavailable");

    const result = loadedResult();
    record(result["document"])["revision"] = 6;
    record(result["savePoint"])["revision"] = 6;
    result["history"] = history;
    expectIssue(validateLoadResult(result), "repository.current-history-snapshot-unavailable");
  });

  it("rejects a v1 history graph at the repository boundary", () => {
    const history = historyGraph();
    history["schemaVersion"] = 1;
    const request = saveRequest();
    request["history"] = history;
    expect(validateSaveRequest(request)).not.toHaveLength(0);

    const result = loadedResult();
    result["history"] = history;
    expect(validateLoadResult(result)).not.toHaveLength(0);
  });

  it("rejects stale save requests without mutating authority", () => {
    const stale = saveRequest();
    stale["baseRevision"] = 4;
    expectIssue(validateSaveRequest(stale), "repository.save-base-revision-mismatch");
  });

  it("rejects history from another document or revision", () => {
    const wrongDocument = saveRequest();
    record(wrongDocument["history"])["documentId"] = "doc-other";
    expectIssue(validateSaveRequest(wrongDocument), "repository.save-history-document-mismatch");

    const wrongRevision = saveRequest();
    const document = linearDocument();
    document["revision"] = 6;
    wrongRevision["document"] = document;
    wrongRevision["baseRevision"] = 6;
    expectIssue(validateSaveRequest(wrongRevision), "repository.save-history-revision-mismatch");
  });

  it("validates saved results and save-point identity", () => {
    expect(expectValid(parseSaveResult(savedResult())).status).toBe("saved");

    const mismatch = savedResult();
    record(mismatch["savePoint"])["revision"] = 4;
    expectIssue(validateSaveResult(mismatch), "repository.savepoint-revision-mismatch");

    const wrongDocument = savedResult();
    record(wrongDocument["savePoint"])["documentId"] = "doc-other";
    expectIssue(validateSaveResult(wrongDocument), "repository.savepoint-document-mismatch");
  });

  it("requires stale save rejections to report the current revision", () => {
    const rejected = {
      status: "rejected",
      schemaVersion: 1,
      documentId: "doc-annotated-linear",
      reason: "stale",
      diagnostics: [
        {
          code: "repository.stale",
          path: "$.baseRevision",
          message: "Revision 5 is stale",
          severity: "error",
        },
      ],
      currentRevision: null,
    };
    expectIssue(validateSaveResult(rejected), "repository.stale-without-current-revision");
  });

  it("requires failed save and load results to carry an error diagnostic", () => {
    const saveRejected = {
      status: "rejected",
      schemaVersion: 1,
      documentId: "doc-annotated-linear",
      reason: "invalid",
      diagnostics: [
        {
          code: "repository.notice",
          path: "$",
          message: "Only a warning",
          severity: "warning",
        },
      ],
      currentRevision: null,
    };
    expectIssue(validateSaveResult(saveRejected), "repository.rejection-without-error");

    const loadFailed = {
      status: "failed",
      schemaVersion: 1,
      documentId: "doc-annotated-linear",
      reason: "invalid",
      diagnostics: [
        {
          code: "repository.notice",
          path: "$",
          message: "Only a warning",
          severity: "warning",
        },
      ],
    };
    expectIssue(validateLoadResult(loadFailed), "repository.failure-without-error");
  });

  it("validates a loaded document, history and save point together", () => {
    expect(expectValid(parseLoadResult(loadedResult())).status).toBe("loaded");

    const wrongSavePoint = loadedResult();
    record(wrongSavePoint["savePoint"])["documentId"] = "doc-other";
    expectIssue(validateLoadResult(wrongSavePoint), "repository.load-savepoint-document-mismatch");

    const wrongHistory = loadedResult();
    record(wrongHistory["history"])["documentId"] = "doc-other";
    expectIssue(validateLoadResult(wrongHistory), "repository.load-history-document-mismatch");
  });

  it("keys documents by ID so same-named documents remain distinct", () => {
    const first = expectValid(parseMoleculeDocument(linearDocument()));
    const secondFixture = linearDocument();
    secondFixture["documentId"] = "doc-annotated-linear-second";
    const second = expectValid(parseMoleculeDocument(secondFixture));

    expect(first.name).toBe(second.name);
    expect(first.documentId).not.toBe(second.documentId);

    const firstRequest = saveRequest();
    firstRequest["history"] = null;
    const secondRequest = saveRequest();
    secondRequest["document"] = secondFixture;
    secondRequest["history"] = null;

    expectValid(parseSaveRequest(firstRequest));
    expectValid(parseSaveRequest(secondRequest));
  });

  it("requires a nullable SHA-256 History fingerprint in save points", () => {
    const saved = savedResult();
    record(record(saved["savePoint"]))["historyFingerprint"] = null;
    expect(expectValid(parseSaveResult(saved)).status).toBe("saved");

    const missing = savedResult();
    delete record(missing["savePoint"])["historyFingerprint"];
    expectIssue(validateSaveResult(missing), "schema.invalid_type");

    const malformed = savedResult();
    record(record(malformed["savePoint"]))["historyFingerprint"] = "not-a-digest";
    expectIssue(validateSaveResult(malformed), "schema.invalid_format");

    const loadedWithNoHistory = loadedResult();
    loadedWithNoHistory["history"] = null;
    record(record(loadedWithNoHistory["savePoint"]))["historyFingerprint"] = null;
    expectValid(parseLoadResult(loadedWithNoHistory));

    const digestWithoutHistory = loadedResult();
    digestWithoutHistory["history"] = null;
    expectIssue(
      validateLoadResult(digestWithoutHistory),
      "repository.load-savepoint-history-fingerprint-mismatch",
    );

    const historyWithoutDigest = loadedResult();
    record(record(historyWithoutDigest["savePoint"]))["historyFingerprint"] = null;
    expectIssue(
      validateLoadResult(historyWithoutDigest),
      "repository.load-savepoint-history-fingerprint-mismatch",
    );
  });

  it("owns save-point dirty semantics in core, including a History-only difference", () => {
    const document = expectValid(parseMoleculeDocument(linearDocument()));
    const cleanPoint = {
      documentId: document.documentId,
      revision: document.revision,
      historyFingerprint: HISTORY_FINGERPRINT,
      savedAt: "2026-01-03T00:00:00Z",
      formatId: "snapgene-dna",
    };

    expect(computeDirtyState(document, null, HISTORY_FINGERPRINT)).toMatchObject({
      dirty: true,
      savedRevision: null,
      savedHistoryFingerprint: null,
      historyFingerprint: HISTORY_FINGERPRINT,
      reason: "never-saved",
    });
    expect(computeDirtyState(document, cleanPoint, HISTORY_FINGERPRINT)).toMatchObject({
      dirty: false,
      savedHistoryFingerprint: HISTORY_FINGERPRINT,
      historyFingerprint: HISTORY_FINGERPRINT,
      reason: "clean",
    });
    expect(
      computeDirtyState(document, { ...cleanPoint, revision: 4 }, HISTORY_FINGERPRINT),
    ).toMatchObject({
      dirty: true,
      savedRevision: 4,
      reason: "revision-changed",
    });
    expect(
      computeDirtyState(document, { ...cleanPoint, documentId: "doc-other" }, HISTORY_FINGERPRINT),
    ).toMatchObject({
      dirty: true,
      reason: "document-id-mismatch",
    });
    const differentHistory = "b".repeat(64);
    expect(computeDirtyState(document, cleanPoint, differentHistory)).toMatchObject({
      dirty: true,
      revision: document.revision,
      savedRevision: document.revision,
      historyFingerprint: differentHistory,
      savedHistoryFingerprint: HISTORY_FINGERPRINT,
      reason: "history-changed",
    });
    expect(computeDirtyState(document, cleanPoint, null)).toMatchObject({
      dirty: true,
      historyFingerprint: null,
      savedHistoryFingerprint: HISTORY_FINGERPRINT,
      reason: "history-changed",
    });
  });
});
