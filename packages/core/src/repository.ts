/**
 * Injectable persistence port.
 *
 * Core owns the document lifecycle contract and save-point/dirty semantics;
 * a format adapter implements the port. Every save/load result carries
 * diagnostics so unsupported primer IDs, qualifiers, metadata or history are
 * surfaced, never silently dropped. Documents are keyed by `documentId`, so
 * same-named documents coexist.
 */
import * as z from "zod";

import { historyGraphIssues, historyGraphSchema, type HistoryGraph } from "./history.js";
import { validatedSnapshotDocument } from "./history-runtime.js";
import { documentIssues, moleculeDocumentSchema, type MoleculeDocument } from "./document.js";
import { deepEqualJson } from "./runtime/stable-json.js";
import { nonEmptyTextSchema, revisionSchema, stableIdSchema, timestampSchema } from "./scalars.js";
import {
  appendDiagnostic,
  diagnostic,
  diagnosticSchema,
  parseContract,
  rebaseDiagnostics,
  schemaVersionSchema,
  type Diagnostic,
  type ValidationResult,
} from "./validation.js";

export const PRESERVATION_FEATURES = Object.freeze([
  "feature-ids",
  "primer-ids",
  "primer-preparation-metadata",
  "translation-ids",
  "qualifiers",
  "unknown-metadata",
  "history",
  "methylation",
  "provenance",
  "edit-markers",
] as const);

const preservationFeatureSchema = z.enum(PRESERVATION_FEATURES);
export type PreservationFeature = z.infer<typeof preservationFeatureSchema>;

const omissionSchema = z
  .strictObject({
    feature: preservationFeatureSchema,
    reason: nonEmptyTextSchema,
  })
  .readonly();

const repositoryCapabilitiesSchema = z
  .strictObject({
    formatId: stableIdSchema,
    formatVersion: nonEmptyTextSchema,
    preserves: z.array(preservationFeatureSchema).max(32).readonly(),
    omissions: z.array(omissionSchema).max(32).readonly(),
  })
  .readonly();
export type RepositoryCapabilities = z.infer<typeof repositoryCapabilitiesSchema>;

const historyFingerprintSchema = z
  .string()
  .regex(
    /^[0-9a-f]{64}$/,
    "historyFingerprint must be a lowercase SHA-256 hex digest or null for no History",
  )
  .nullable();

export const savePointSchema = z
  .strictObject({
    documentId: stableIdSchema,
    revision: revisionSchema,
    historyFingerprint: historyFingerprintSchema,
    savedAt: timestampSchema,
    formatId: stableIdSchema,
  })
  .readonly();
export type SavePoint = z.infer<typeof savePointSchema>;

const saveRequestSchema = z
  .strictObject({
    schemaVersion: schemaVersionSchema,
    baseRevision: revisionSchema,
    document: moleculeDocumentSchema,
    history: historyGraphSchema.nullable(),
  })
  .readonly();
export type SaveRequest = z.infer<typeof saveRequestSchema>;

const savedResultSchema = z
  .strictObject({
    status: z.literal("saved"),
    schemaVersion: schemaVersionSchema,
    documentId: stableIdSchema,
    revision: revisionSchema,
    savePoint: savePointSchema,
    diagnostics: z.array(diagnosticSchema).max(10_000).readonly(),
  })
  .readonly();

const rejectedSaveResultSchema = z
  .strictObject({
    status: z.literal("rejected"),
    schemaVersion: schemaVersionSchema,
    documentId: stableIdSchema,
    reason: z.enum(["stale", "unsupported", "invalid"]),
    diagnostics: z.array(diagnosticSchema).min(1).max(10_000).readonly(),
    currentRevision: revisionSchema.nullable(),
  })
  .readonly();

const saveResultSchema = z.discriminatedUnion("status", [
  savedResultSchema,
  rejectedSaveResultSchema,
]);
export type SaveResult = z.infer<typeof saveResultSchema>;

const loadedResultSchema = z
  .strictObject({
    status: z.literal("loaded"),
    schemaVersion: schemaVersionSchema,
    document: moleculeDocumentSchema,
    history: historyGraphSchema.nullable(),
    savePoint: savePointSchema.nullable(),
    diagnostics: z.array(diagnosticSchema).max(10_000).readonly(),
  })
  .readonly();

const failedLoadResultSchema = z
  .strictObject({
    status: z.literal("failed"),
    schemaVersion: schemaVersionSchema,
    documentId: stableIdSchema.nullable(),
    reason: z.enum(["not-found", "invalid", "unsupported"]),
    diagnostics: z.array(diagnosticSchema).min(1).max(10_000).readonly(),
  })
  .readonly();

const loadResultSchema = z.discriminatedUnion("status", [
  loadedResultSchema,
  failedLoadResultSchema,
]);
export type LoadResult = z.infer<typeof loadResultSchema>;

export interface DocumentRepository {
  readonly capabilities: RepositoryCapabilities;
  save(request: SaveRequest): Promise<SaveResult>;
  load(documentId: string): Promise<LoadResult>;
}

type DirtyReason =
  | "clean"
  | "never-saved"
  | "document-id-mismatch"
  | "revision-changed"
  | "history-changed";

function currentHistorySnapshotIssues(
  document: MoleculeDocument,
  history: HistoryGraph,
  path: string,
): readonly Diagnostic[] {
  const snapshot = validatedSnapshotDocument(history);
  if (snapshot === null) {
    return [
      diagnostic(
        "repository.current-history-snapshot-unavailable",
        path,
        "The selected current History state must have an available complete snapshot",
      ),
    ];
  }
  if (!deepEqualJson(snapshot, document)) {
    return [
      diagnostic(
        "repository.current-history-snapshot-mismatch",
        path,
        "The current History snapshot must equal the repository document",
      ),
    ];
  }
  return [];
}

interface DirtyState {
  readonly dirty: boolean;
  readonly documentId: string;
  readonly revision: number;
  readonly savedRevision: number | null;
  readonly historyFingerprint: string | null;
  readonly savedHistoryFingerprint: string | null;
  readonly reason: DirtyReason;
}

export function computeDirtyState(
  document: MoleculeDocument,
  savePoint: SavePoint | null,
  historyFingerprint: string | null,
): DirtyState {
  if (savePoint === null) {
    return {
      dirty: true,
      documentId: document.documentId,
      revision: document.revision,
      savedRevision: null,
      historyFingerprint,
      savedHistoryFingerprint: null,
      reason: "never-saved",
    };
  }
  if (savePoint.documentId !== document.documentId) {
    return {
      dirty: true,
      documentId: document.documentId,
      revision: document.revision,
      savedRevision: savePoint.revision,
      historyFingerprint,
      savedHistoryFingerprint: savePoint.historyFingerprint,
      reason: "document-id-mismatch",
    };
  }
  if (savePoint.revision !== document.revision) {
    return {
      dirty: true,
      documentId: document.documentId,
      revision: document.revision,
      savedRevision: savePoint.revision,
      historyFingerprint,
      savedHistoryFingerprint: savePoint.historyFingerprint,
      reason: "revision-changed",
    };
  }
  if (savePoint.historyFingerprint !== historyFingerprint) {
    return {
      dirty: true,
      documentId: document.documentId,
      revision: document.revision,
      savedRevision: savePoint.revision,
      historyFingerprint,
      savedHistoryFingerprint: savePoint.historyFingerprint,
      reason: "history-changed",
    };
  }
  return {
    dirty: false,
    documentId: document.documentId,
    revision: document.revision,
    savedRevision: savePoint.revision,
    historyFingerprint,
    savedHistoryFingerprint: savePoint.historyFingerprint,
    reason: "clean",
  };
}

function capabilitiesIssues(capabilities: RepositoryCapabilities): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  const preserved = new Set<string>();
  capabilities.preserves.forEach((feature, index) => {
    if (preserved.has(feature)) {
      appendDiagnostic(
        issues,
        "repository.duplicate-preservation",
        `$.preserves[${String(index)}]`,
        `Duplicate preservation capability ${JSON.stringify(feature)}`,
      );
    }
    preserved.add(feature);
  });
  const omitted = new Set<string>();
  capabilities.omissions.forEach((omission, index) => {
    if (preserved.has(omission.feature)) {
      appendDiagnostic(
        issues,
        "repository.omission-conflicts-with-preservation",
        `$.omissions[${String(index)}]`,
        `Capability ${JSON.stringify(omission.feature)} cannot be both preserved and omitted`,
      );
    }
    if (omitted.has(omission.feature)) {
      appendDiagnostic(
        issues,
        "repository.duplicate-omission",
        `$.omissions[${String(index)}]`,
        `Duplicate omission ${JSON.stringify(omission.feature)}`,
      );
    }
    omitted.add(omission.feature);
  });
  // Every category must be explicit so a format cannot leave a possible loss
  // undocumented.
  PRESERVATION_FEATURES.forEach((feature) => {
    if (!preserved.has(feature) && !omitted.has(feature)) {
      appendDiagnostic(
        issues,
        "repository.undocumented-capability",
        "$.omissions",
        `Capability ${JSON.stringify(feature)} must be declared as preserved or omitted with a reason`,
      );
    }
  });
  return issues;
}

function saveRequestIssues(request: SaveRequest): readonly Diagnostic[] {
  const issues: Diagnostic[] = [
    ...rebaseDiagnostics(documentIssues(request.document), "$.document"),
  ];
  if (request.history !== null) {
    issues.push(...rebaseDiagnostics(historyGraphIssues(request.history), "$.history"));
  }
  if (request.baseRevision !== request.document.revision) {
    appendDiagnostic(
      issues,
      "repository.save-base-revision-mismatch",
      "$.baseRevision",
      `Save baseRevision ${String(request.baseRevision)} must equal document revision ${String(request.document.revision)}`,
    );
  }
  if (request.history !== null) {
    if (request.history.documentId !== request.document.documentId) {
      appendDiagnostic(
        issues,
        "repository.save-history-document-mismatch",
        "$.history.documentId",
        "Saved history must belong to the saved document",
      );
    }
    const current = request.history.events.find(
      (event) => event.id === request.history?.currentEventId,
    );
    if (current !== undefined && current.revision !== request.document.revision) {
      appendDiagnostic(
        issues,
        "repository.save-history-revision-mismatch",
        "$.history.currentEventId",
        `Current history revision ${String(current.revision)} must equal document revision ${String(request.document.revision)}`,
      );
    }
    issues.push(
      ...currentHistorySnapshotIssues(
        request.document,
        request.history,
        "$.history.currentStateId",
      ),
    );
  }
  return issues;
}

function saveResultIssues(result: SaveResult): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (result.status === "saved") {
    if (result.savePoint.documentId !== result.documentId) {
      appendDiagnostic(
        issues,
        "repository.savepoint-document-mismatch",
        "$.savePoint.documentId",
        "Save point must belong to the saved document",
      );
    }
    if (result.savePoint.revision !== result.revision) {
      appendDiagnostic(
        issues,
        "repository.savepoint-revision-mismatch",
        "$.savePoint.revision",
        "Save point revision must equal the saved revision",
      );
    }
  } else {
    if (!result.diagnostics.some((entry) => entry.severity === "error")) {
      appendDiagnostic(
        issues,
        "repository.rejection-without-error",
        "$.diagnostics",
        "A rejected save must include at least one error diagnostic",
      );
    }
    if (result.reason === "stale" && result.currentRevision === null) {
      appendDiagnostic(
        issues,
        "repository.stale-without-current-revision",
        "$.currentRevision",
        "A stale save rejection must report the current revision",
      );
    }
  }
  return issues;
}

function loadSavePointIssues(
  savePoint: SavePoint,
  document: MoleculeDocument,
  history: HistoryGraph | null,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (savePoint.documentId !== document.documentId) {
    appendDiagnostic(
      issues,
      "repository.load-savepoint-document-mismatch",
      "$.savePoint.documentId",
      "Loaded save point must belong to the loaded document",
    );
  }
  if (savePoint.revision !== document.revision) {
    appendDiagnostic(
      issues,
      "repository.load-savepoint-revision-mismatch",
      "$.savePoint.revision",
      "Loaded save point revision must equal the document revision",
    );
  }
  if ((savePoint.historyFingerprint === null) !== (history === null)) {
    appendDiagnostic(
      issues,
      "repository.load-savepoint-history-fingerprint-mismatch",
      "$.savePoint.historyFingerprint",
      "Loaded save point historyFingerprint must be null when History is absent and a SHA-256 digest when History is present",
    );
  }
  return issues;
}

function loadResultIssues(result: LoadResult): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (result.status === "failed") {
    if (!result.diagnostics.some((entry) => entry.severity === "error")) {
      appendDiagnostic(
        issues,
        "repository.failure-without-error",
        "$.diagnostics",
        "A failed load must include at least one error diagnostic",
      );
    }
    return issues;
  }
  issues.push(...rebaseDiagnostics(documentIssues(result.document), "$.document"));
  if (result.savePoint !== null) {
    issues.push(...loadSavePointIssues(result.savePoint, result.document, result.history));
  }
  if (result.history !== null) {
    issues.push(...rebaseDiagnostics(historyGraphIssues(result.history), "$.history"));
    if (result.history.documentId !== result.document.documentId) {
      appendDiagnostic(
        issues,
        "repository.load-history-document-mismatch",
        "$.history.documentId",
        "Loaded history must belong to the loaded document",
      );
    }
    const current = result.history.events.find(
      (event) => event.id === result.history?.currentEventId,
    );
    if (current !== undefined && current.revision !== result.document.revision) {
      appendDiagnostic(
        issues,
        "repository.load-history-revision-mismatch",
        "$.history.currentEventId",
        "Current history revision must equal the loaded document revision",
      );
    }
    issues.push(
      ...currentHistorySnapshotIssues(result.document, result.history, "$.history.currentStateId"),
    );
  }
  return issues;
}

export function parseRepositoryCapabilities(
  input: unknown,
): ValidationResult<RepositoryCapabilities> {
  return parseContract(input, repositoryCapabilitiesSchema, capabilitiesIssues);
}

export function validateRepositoryCapabilities(input: unknown): readonly Diagnostic[] {
  const parsed = parseRepositoryCapabilities(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

export function parseSaveRequest(input: unknown): ValidationResult<SaveRequest> {
  return parseContract(input, saveRequestSchema, saveRequestIssues);
}

export function validateSaveRequest(input: unknown): readonly Diagnostic[] {
  const parsed = parseSaveRequest(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

export function parseSaveResult(input: unknown): ValidationResult<SaveResult> {
  return parseContract(input, saveResultSchema, saveResultIssues);
}

export function validateSaveResult(input: unknown): readonly Diagnostic[] {
  const parsed = parseSaveResult(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

export function parseLoadResult(input: unknown): ValidationResult<LoadResult> {
  return parseContract(input, loadResultSchema, loadResultIssues);
}

export function validateLoadResult(input: unknown): readonly Diagnostic[] {
  const parsed = parseLoadResult(input);
  return parsed.ok ? [] : parsed.diagnostics;
}
