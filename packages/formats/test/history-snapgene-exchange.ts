/**
 * Test-only native SnapGene History exchange decision gate.
 *
 * This module is intentionally not exported from the `@slapgene/formats`
 * package entry point. It triages an existing native History source without
 * adding a production save path, a mutation wire profile or any operation
 * semantics. Its three outcomes are:
 *
 * - unchanged-preservation: return the exact bound source bytes when the
 *   source bytes, parsed document and v2 History graph are still unchanged;
 * - verified-regeneration: delegate a new v2-only single-edge candidate to the
 *   existing test-only C writer and tag the exact C profile;
 * - unsupported-change-refusal: refuse any changed existing native source,
 *   source-binding mismatch or out-of-profile candidate without output bytes.
 */
import { createHash } from "node:crypto";

import {
  parseHistoryGraph,
  parseMoleculeDocument,
  rebaseDiagnostics,
  stableJson,
  type Diagnostic,
  type HistoryGraph,
  type MoleculeDocument,
} from "@slapgene/core";

import { diagnostic } from "../src/diagnostics.js";
import { decodeSnapgeneNativeDocumentHistory } from "../src/history-snapgene-reader.js";
import { historyFingerprint } from "../src/project.js";
import { parseSnapGeneDna } from "../src/snapgene.js";
import { writeSnapgeneNativeHistoryDna } from "./history-snapgene-writer.js";

export const NATIVE_HISTORY_C_PROFILE = "snapgene-native-history-single-edge-v2" as const;

const MAX_REFUSAL_ENTRIES = 32;

const CODE = Object.freeze({
  sourceBinding: "codec.history.native-exchange-source-binding",
  unsupportedChange: "codec.history.native-exchange-unsupported-change",
});

export interface NativeExchangeSourceBinding {
  readonly bytesSha256: string;
  readonly documentFingerprint: string;
  readonly historyFingerprint: string;
}

export interface NativeExchangeSource {
  readonly bytes: Uint8Array;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
  readonly binding: NativeExchangeSourceBinding;
}

export interface NativeExchangeCandidate {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
}

export interface NativeExchangeRequest {
  readonly source: NativeExchangeSource | null;
  readonly candidate: NativeExchangeCandidate;
}

export type NativeExchangeDecision =
  | {
      readonly outcome: "unchanged-preservation";
      readonly bytes: Uint8Array;
      readonly profile: "unchanged-source-bytes";
      readonly historyFingerprint: string;
    }
  | {
      readonly outcome: "verified-regeneration";
      readonly bytes: Uint8Array;
      readonly profile: typeof NATIVE_HISTORY_C_PROFILE;
      readonly historyFingerprint: string;
    }
  | {
      readonly outcome: "unsupported-change-refusal";
      readonly diagnostics: readonly Diagnostic[];
      readonly changedPaths: readonly string[];
      readonly historyFingerprint: string | null;
    };

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function documentFingerprint(document: MoleculeDocument): string {
  return createHash("sha256").update(stableJson(document)).digest("hex");
}

function validatedHistoryFingerprint(history: HistoryGraph): string {
  const value = historyFingerprint(history);
  if (value === null) {
    throw new RangeError("Exchange decision requires a validated History graph");
  }
  return value;
}

function refusalDecision(
  diagnostics: readonly Diagnostic[],
  changedPaths: readonly string[],
  fingerprint: string | null,
): NativeExchangeDecision {
  return {
    outcome: "unsupported-change-refusal",
    diagnostics: diagnostics.slice(0, MAX_REFUSAL_ENTRIES),
    changedPaths: changedPaths.slice(0, MAX_REFUSAL_ENTRIES),
    historyFingerprint: fingerprint,
  };
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectObjectChanges(
  prefix: string,
  left: Record<string, unknown>,
  right: Record<string, unknown>,
  changed: string[],
): void {
  const keys = Array.from(new Set([...Object.keys(left), ...Object.keys(right)])).sort();
  for (const key of keys) {
    if (changed.length >= MAX_REFUSAL_ENTRIES) return;
    const path = `${prefix}.${key}`;
    if (key in left && key in right) {
      collectChangedPaths(path, left[key], right[key], changed);
    } else {
      changed.push(path);
    }
  }
}

function collectArrayChanges(
  prefix: string,
  left: readonly unknown[],
  right: readonly unknown[],
  changed: string[],
): void {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (changed.length >= MAX_REFUSAL_ENTRIES) return;
    const path = `${prefix}[${String(index)}]`;
    if (index >= left.length || index >= right.length) {
      changed.push(path);
    } else {
      collectChangedPaths(path, left[index], right[index], changed);
    }
  }
}

function collectChangedPaths(
  prefix: string,
  left: unknown,
  right: unknown,
  changed: string[],
): void {
  if (changed.length >= MAX_REFUSAL_ENTRIES || left === right) return;
  if (isRecordValue(left) && isRecordValue(right)) {
    collectObjectChanges(prefix, left, right, changed);
    return;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    collectArrayChanges(prefix, left, right, changed);
    return;
  }
  changed.push(prefix);
}

function sourceBindingIssues(
  source: NativeExchangeSource,
  document: MoleculeDocument,
  history: HistoryGraph,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (sha256Hex(source.bytes) !== source.binding.bytesSha256) {
    issues.push(
      diagnostic(
        CODE.sourceBinding,
        "$.source.binding.bytesSha256",
        "Source bytes no longer match the bound byte digest",
      ),
    );
  }
  if (documentFingerprint(document) !== source.binding.documentFingerprint) {
    issues.push(
      diagnostic(
        CODE.sourceBinding,
        "$.source.binding.documentFingerprint",
        "Source parsed document no longer matches the bound document fingerprint",
      ),
    );
  }
  if (validatedHistoryFingerprint(history) !== source.binding.historyFingerprint) {
    issues.push(
      diagnostic(
        CODE.sourceBinding,
        "$.source.binding.historyFingerprint",
        "Source History graph no longer matches the bound History fingerprint",
      ),
    );
  }
  return issues;
}

function decodeNativeHistoryForSource(
  document: MoleculeDocument,
  history: HistoryGraph,
): ReturnType<typeof decodeSnapgeneNativeDocumentHistory> {
  const branch = history.branches.length === 1 ? history.branches[0] : undefined;
  return decodeSnapgeneNativeDocumentHistory(
    document,
    branch === undefined ? {} : { branchName: branch.name },
  );
}

function sourceConsistencyIssues(
  source: NativeExchangeSource,
  document: MoleculeDocument,
  history: HistoryGraph,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  const currentState = history.states.find((state) => state.stateId === history.currentStateId);
  if (
    currentState === undefined ||
    currentState.kind !== "snapshot" ||
    currentState.availability !== "available"
  ) {
    issues.push(
      diagnostic(
        CODE.sourceBinding,
        "$.source.history.currentStateId",
        "Source History current state must be an available snapshot",
      ),
    );
  } else if (stableJson(currentState.document) !== stableJson(document)) {
    issues.push(
      diagnostic(
        CODE.sourceBinding,
        "$.source.history.currentStateId.document",
        "Source parsed document must equal the complete current History snapshot",
      ),
    );
  }

  const reparsed = parseSnapGeneDna(source.bytes, {
    documentId: document.documentId,
    revision: document.revision,
    name: document.name,
  });
  if (!reparsed.ok) {
    issues.push(
      diagnostic(
        CODE.sourceBinding,
        "$.source.bytes",
        "Source bytes are not a parseable SnapGene document",
      ),
    );
    return issues;
  }
  if (stableJson(reparsed.value) !== stableJson(document)) {
    issues.push(
      diagnostic(
        CODE.sourceBinding,
        "$.source.document",
        "Source parsed document is not the document encoded by source bytes",
      ),
    );
    return issues;
  }
  const decoded = decodeNativeHistoryForSource(reparsed.value, history);
  if (!decoded.ok || decoded.value === null) {
    issues.push(
      diagnostic(
        CODE.sourceBinding,
        "$.source.history",
        "Source bytes do not retain a decodable native History graph",
      ),
    );
    return issues;
  }
  if (stableJson(decoded.value) !== stableJson(history)) {
    issues.push(
      diagnostic(
        CODE.sourceBinding,
        "$.source.history",
        "Source History graph is not the graph retained by source bytes",
      ),
    );
  }
  return issues;
}

/**
 * Bind one parsed native source to its exact bytes, document and History
 * fingerprint. The binding is revalidated on every decision; it is not a
 * production save identity.
 */
export function bindNativeExchangeSource(
  bytes: Uint8Array,
  document: MoleculeDocument,
  history: HistoryGraph,
): NativeExchangeSource {
  const parsedDocument = parseMoleculeDocument(document);
  if (!parsedDocument.ok) {
    throw new RangeError("Exchange source binding requires a validated document");
  }
  const parsedHistory = parseHistoryGraph(history);
  if (!parsedHistory.ok) {
    throw new RangeError("Exchange source binding requires a validated History graph");
  }
  return {
    bytes,
    document: parsedDocument.value,
    history: parsedHistory.value,
    binding: {
      bytesSha256: sha256Hex(bytes),
      documentFingerprint: documentFingerprint(parsedDocument.value),
      historyFingerprint: validatedHistoryFingerprint(parsedHistory.value),
    },
  };
}

/**
 * Pure triage for one native History exchange request. Only an absent source
 * may delegate to the existing test-only C writer; any existing source is
 * preserved byte-for-byte or refused.
 */
export function decideNativeHistoryExchange(
  request: NativeExchangeRequest,
): NativeExchangeDecision {
  const parsedCandidateDocument = parseMoleculeDocument(request.candidate.document);
  if (!parsedCandidateDocument.ok) {
    return refusalDecision(
      rebaseDiagnostics(parsedCandidateDocument.diagnostics, "$.candidate.document"),
      [],
      null,
    );
  }
  const parsedCandidateHistory = parseHistoryGraph(request.candidate.history);
  if (!parsedCandidateHistory.ok) {
    return refusalDecision(
      rebaseDiagnostics(parsedCandidateHistory.diagnostics, "$.candidate.history"),
      [],
      null,
    );
  }
  const candidateDocument = parsedCandidateDocument.value;
  const candidateHistory = parsedCandidateHistory.value;
  const candidateFingerprint = validatedHistoryFingerprint(candidateHistory);

  if (request.source === null) {
    const written = writeSnapgeneNativeHistoryDna(candidateDocument, candidateHistory);
    if (!written.ok) {
      return refusalDecision(
        rebaseDiagnostics(written.diagnostics, "$.candidate"),
        [],
        candidateFingerprint,
      );
    }
    return {
      outcome: "verified-regeneration",
      bytes: written.value,
      profile: NATIVE_HISTORY_C_PROFILE,
      historyFingerprint: candidateFingerprint,
    };
  }

  const source = request.source;
  const parsedSourceDocument = parseMoleculeDocument(source.document);
  if (!parsedSourceDocument.ok) {
    return refusalDecision(
      rebaseDiagnostics(parsedSourceDocument.diagnostics, "$.source.document"),
      [],
      candidateFingerprint,
    );
  }
  const parsedSourceHistory = parseHistoryGraph(source.history);
  if (!parsedSourceHistory.ok) {
    return refusalDecision(
      rebaseDiagnostics(parsedSourceHistory.diagnostics, "$.source.history"),
      [],
      candidateFingerprint,
    );
  }
  const sourceDocument = parsedSourceDocument.value;
  const sourceHistory = parsedSourceHistory.value;
  const bindingIssues = [
    ...sourceBindingIssues(source, sourceDocument, sourceHistory),
    ...sourceConsistencyIssues(source, sourceDocument, sourceHistory),
  ];
  if (bindingIssues.length > 0) {
    return refusalDecision(bindingIssues, [], candidateFingerprint);
  }

  const changedPaths: string[] = [];
  collectChangedPaths("$.candidate.document", sourceDocument, candidateDocument, changedPaths);
  collectChangedPaths("$.candidate.history", sourceHistory, candidateHistory, changedPaths);
  if (changedPaths.length > 0) {
    const issues = changedPaths
      .slice(0, MAX_REFUSAL_ENTRIES)
      .map((path) =>
        diagnostic(
          CODE.unsupportedChange,
          path,
          `Existing native History source change at ${path} has no independently accepted exchange profile`,
        ),
      );
    return refusalDecision(issues, changedPaths, candidateFingerprint);
  }

  if (candidateFingerprint !== source.binding.historyFingerprint) {
    return refusalDecision(
      [
        diagnostic(
          CODE.sourceBinding,
          "$.source.binding.historyFingerprint",
          "Preserved History fingerprint no longer matches the source binding",
        ),
      ],
      [],
      candidateFingerprint,
    );
  }

  return {
    outcome: "unchanged-preservation",
    bytes: source.bytes,
    profile: "unchanged-source-bytes",
    historyFingerprint: candidateFingerprint,
  };
}
