/**
 * SlapGene v2 project container.
 *
 * A `.sdna` v2 file is one ZIP container with a versioned manifest, one
 * validated `MoleculeDocument` per `documents/<id>.json`, one validated
 * `HistoryGraph` per `history/<id>.json`, one `SavePoint` per
 * `savepoints/<id>.json`, and an optional `legacy/<id>.json` payload carrying
 * fields imported from a v1 project that have no canonical counterpart.
 *
 * Edit markers are canonical document fields, so they live inside the document
 * entry rather than a parallel file. Unknown ZIP entries are preserved and
 * re-emitted byte for byte, so a future writer cannot silently delete data it
 * does not understand.
 *
 * This module is deliberately framework independent: it consumes and returns
 * `Uint8Array`/JSON only. It performs no filesystem, Electron or DOM access.
 * The crash-safe write contract around the final rename lives in `recovery.ts`.
 */
import {
  checkJsonResourceBounds,
  fromZodError,
  isGelDocument,
  parseGelDocument,
  parseHistoryGraph,
  parseMoleculeDocument,
  primerHybridizationPolicySchema,
  rebaseDiagnostics,
  savePointSchema,
  stableIdSchema,
  stableJson,
  timestampSchema,
  withoutActiveDocumentMetadata,
  withoutNativePreservationContext,
  type Diagnostic,
  type Document,
  type HistoryGraph,
  type JsonObject,
  type MoleculeDocument,
  type PrimerHybridizationPolicy,
  type SavePoint,
  type Timestamp,
} from "@slapgene/core";
import { unzipSync, zipSync, type Zippable } from "fflate";
import * as z from "zod";

import { canonicalJsonBytes } from "./canonical-json.js";
import { FORMAT_IDS } from "./capabilities.js";
import { crc32 } from "./crc32.js";
import { historyFingerprint, historyFingerprintOrUndefined } from "./history-fingerprint.js";
import { diagnostic, fail, succeed, type CodecResult } from "./diagnostics.js";
import {
  NATIVE_PRESERVATION_METADATA_FIELD,
  NATIVE_REASON_CODES,
  readPersistedNativePreservationContext,
  verifyNativePreservationContext,
  type NativePreservationContext,
} from "./history-native-preservation.js";
import { decodeSnapgeneNativeDocumentHistory } from "./history-snapgene-reader.js";

export const PROJECT_SCHEMA_VERSION = 1 as const;
export const PROJECT_FORMAT_VERSION = 2 as const;
export const PROJECT_FORMAT_ID = FORMAT_IDS.opengeneProject;
export const PROJECT_MANIFEST_PATH = "manifest.json";

export { historyFingerprint } from "./history-fingerprint.js";
/**
 * Active-document preservation metadata policy shared by project, recovery and
 * repository persistence.
 *
 * Snapshot-local metadata stays on every History snapshot. Native source
 * preservation context and raw 0x07/0x0b History packets are active-document
 * metadata: they belong only to the active document and its current snapshot.
 * Historical snapshots are normalized by stripping them, and conflicting or
 * stale persisted contexts are removed or downgraded so they never break a
 * valid document load or claim preservation eligibility without source bytes.
 */
type NativePersistencePhase = "write" | "read";

interface NativePersistenceOptions {
  readonly phase: NativePersistencePhase;
  readonly formatId?: string;
  readonly targetBinding?: {
    readonly byteLength: number;
    readonly sha256: string;
  };
}

interface ReconciledNativePersistence {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
  readonly changed: boolean;
}

function asJsonRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function hasRawNativeHistoryPackets(document: MoleculeDocument): boolean {
  const snapgene = asJsonRecord(document.metadata["snapgene"]);
  const blockOrder = snapgene?.["blockOrder"];
  if (!Array.isArray(blockOrder)) return false;
  return blockOrder.some((entry) => {
    const record = asJsonRecord(entry);
    const type = record?.["type"];
    return record?.["role"] === "raw" && (type === 0x07 || type === 0x0b);
  });
}

function contextReferencesRemovedHistory(
  context: NativePreservationContext,
  history: HistoryGraph | null,
): boolean {
  const native = context.nativeHistory;
  if (native.status !== "valid") return false;
  const eventIds = new Set(history?.events.map((event) => event.id) ?? []);
  const stateIds = new Set(history?.states.map((state) => state.stateId) ?? []);
  return native.nodes.some(
    (node) =>
      (node.eventId !== null && !eventIds.has(node.eventId)) ||
      (node.stateId !== null && !stateIds.has(node.stateId)),
  );
}

function rawHistoryMissingFromKeptHistory(
  document: MoleculeDocument,
  history: HistoryGraph | null,
): boolean {
  if (!hasRawNativeHistoryPackets(document)) return false;
  // Compare decoded native identities even after the active molecule changed,
  // so stale raw packets from an edited legacy project are still identified.
  const decoded = decodeSnapgeneNativeDocumentHistory(document, {
    skipRootDocumentValidation: true,
  });
  if (!decoded.ok || decoded.value === null) return false;
  if (history === null) return true;
  const eventIds = new Set(history.events.map((event) => event.id));
  const stateIds = new Set(history.states.map((state) => state.stateId));
  return (
    decoded.value.events.some((event) => !eventIds.has(event.id)) ||
    decoded.value.states.some((state) => !stateIds.has(state.stateId))
  );
}

function downgradedPreservationContext(
  context: NativePreservationContext,
  reasons: readonly string[],
): NativePreservationContext {
  const reasonCodes = [...new Set(reasons)];
  return {
    ...context,
    eligibility: {
      levels: context.eligibility.levels.map((level) => ({
        ...level,
        status: "UNSUPPORTED" as const,
        eligible: false,
        reasonCodes,
        requiredEvidence: [],
        providedEvidence: [],
        affectedRecordIds: [],
        affectedEventIds: [],
        affectedStateIds: [],
      })),
    },
  };
}

function withPreservationContext(
  document: MoleculeDocument,
  context: NativePreservationContext,
): MoleculeDocument {
  const parsed = parseMoleculeDocument({
    ...document,
    metadata: {
      ...document.metadata,
      [NATIVE_PRESERVATION_METADATA_FIELD]: context as unknown as JsonObject,
    },
  });
  return parsed.ok ? parsed.value : document;
}

function historyCarriesPreservationContext(
  document: MoleculeDocument,
  history: HistoryGraph | null,
): boolean {
  const metadata = asJsonRecord(document.metadata);
  if (metadata !== null && Object.hasOwn(metadata, NATIVE_PRESERVATION_METADATA_FIELD)) return true;
  if (history === null) return false;
  return history.states.some((state) => {
    if (state.kind !== "snapshot" || state.availability !== "available") return false;
    const stateMetadata = asJsonRecord(state.document.metadata);
    return (
      stateMetadata !== null && Object.hasOwn(stateMetadata, NATIVE_PRESERVATION_METADATA_FIELD)
    );
  });
}

function synchronizeHistoryWithActiveDocument(
  history: HistoryGraph | null,
  document: MoleculeDocument,
  stripHistoricalActiveMetadata: boolean,
): HistoryGraph | null {
  if (history === null) return null;
  let changed = false;
  const states = history.states.map((state) => {
    if (state.kind !== "snapshot" || state.availability !== "available") return state;
    const nextDocument =
      state.stateId === history.currentStateId
        ? document
        : stripHistoricalActiveMetadata
          ? withoutActiveDocumentMetadata(state.document)
          : state.document;
    if (nextDocument === state.document) return state;
    changed = true;
    return { ...state, document: nextDocument };
  });
  if (!changed) return history;
  const candidate: HistoryGraph = { ...history, states };
  return parseHistoryGraph(candidate).ok ? candidate : history;
}

function readPhasePreservationReasons(
  context: NativePreservationContext,
  document: MoleculeDocument,
  history: HistoryGraph | null,
  options: NativePersistenceOptions,
): readonly string[] {
  const verification = verifyNativePreservationContext(context, {
    sourceBytes: null,
    imported: { document, history },
    current: { document, history },
  });
  const reasons = [...verification.reasonCodes];
  if (options.formatId === "snapgene-dna" && options.targetBinding !== undefined) {
    const matchesBinding =
      context.source.contentDigest.value === options.targetBinding.sha256 &&
      context.source.byteLength === options.targetBinding.byteLength;
    if (!matchesBinding) reasons.push(NATIVE_REASON_CODES.sourceStale);
  }
  return reasons;
}

function resolvePersistedPreservationContext(document: MoleculeDocument): {
  readonly document: MoleculeDocument;
  readonly context: NativePreservationContext | null;
} {
  const metadata = asJsonRecord(document.metadata);
  if (metadata === null || !Object.hasOwn(metadata, NATIVE_PRESERVATION_METADATA_FIELD)) {
    return { document, context: null };
  }
  const persisted = readPersistedNativePreservationContext(document);
  if (!persisted.ok) {
    return { document: withoutNativePreservationContext(document), context: null };
  }
  return { document, context: persisted.value };
}

function readDowngradedContext(
  document: MoleculeDocument,
  context: NativePreservationContext,
  originalDocument: MoleculeDocument,
  history: HistoryGraph | null,
  options: NativePersistenceOptions,
): {
  readonly document: MoleculeDocument;
  readonly downgraded: NativePreservationContext;
} | null {
  if (options.phase !== "read") return null;
  const reasons = readPhasePreservationReasons(context, originalDocument, history, options);
  // Legacy opaque contexts stored beside a later Runtime History are already
  // evaluated as imported-mismatch by the planner; leave that legacy pair
  // untouched rather than rewriting its stored History snapshot. Valid current
  // contexts are always downgraded so missing, stale or tampered source bytes
  // cannot present persisted eligibility as supported.
  const legacyOpaqueMismatch =
    context.nativeHistory.status !== "valid" &&
    reasons.includes(NATIVE_REASON_CODES.importedMismatch);
  if (legacyOpaqueMismatch) return null;
  const downgraded = downgradedPreservationContext(context, reasons);
  if (stableJson(downgraded) === stableJson(context)) return null;
  return { document: withPreservationContext(document, downgraded), downgraded };
}

function reconcilePreservationContext(
  document: MoleculeDocument,
  context: NativePreservationContext | null,
  originalDocument: MoleculeDocument,
  history: HistoryGraph | null,
  options: NativePersistenceOptions,
): MoleculeDocument {
  if (context !== null) {
    if (contextReferencesRemovedHistory(context, history)) {
      return withoutActiveDocumentMetadata(document);
    }
    const downgraded = readDowngradedContext(document, context, originalDocument, history, options);
    return downgraded === null ? document : downgraded.document;
  }
  return rawHistoryMissingFromKeptHistory(document, history)
    ? withoutActiveDocumentMetadata(document)
    : document;
}

export function reconcileNativePersistence(
  document: MoleculeDocument,
  history: HistoryGraph | null,
  options: NativePersistenceOptions = { phase: "write" },
): ReconciledNativePersistence {
  const stripHistoricalActiveMetadata = historyCarriesPreservationContext(document, history);
  const persisted = resolvePersistedPreservationContext(document);
  const nextDocument = reconcilePreservationContext(
    persisted.document,
    persisted.context,
    document,
    history,
    options,
  );
  const nextHistory = synchronizeHistoryWithActiveDocument(
    history,
    nextDocument,
    stripHistoricalActiveMetadata,
  );
  return {
    document: nextDocument,
    history: nextHistory,
    changed: nextDocument !== document || nextHistory !== history,
  };
}

/**
 * Untrusted-container bounds. These are finite protection budgets, not product
 * maxima: a container that would require unbounded memory or entry metadata is
 * rejected before any document is parsed.
 */
export const PROJECT_LIMITS = Object.freeze({
  maxContainerBytes: 256 * 1024 * 1024,
  maxEntries: 10_000,
  maxDocuments: 1_000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalUncompressedBytes: 512 * 1024 * 1024,
  maxManifestBytes: 4 * 1024 * 1024,
  maxPathLength: 1024,
  /** Entries below this size are exempt from the expansion-ratio guard. */
  compressionRatioFloorBytes: 1024 * 1024,
  maxCompressionRatio: 1_000,
});

const nonEmptyPathSchema = z.string().min(1).max(PROJECT_LIMITS.maxPathLength);

export const projectDocumentKindSchema = z.enum(["molecule", "gel"]);
export type ProjectDocumentKind = z.infer<typeof projectDocumentKindSchema>;

export const projectManifestDocumentSchema = z
  .strictObject({
    documentId: stableIdSchema,
    /** A project written before the gel kind existed has no field; it is a molecule. */
    kind: projectDocumentKindSchema.default("molecule"),
    name: z.string().min(1).max(1024),
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    documentPath: nonEmptyPathSchema,
    historyPath: nonEmptyPathSchema.nullable(),
    savePointPath: nonEmptyPathSchema.nullable(),
    legacyPath: nonEmptyPathSchema.nullable(),
    /**
     * An optional per-document analysis policy. Absent means the application's
     * own small/large template setting; a gel never carries one. It is analysis
     * input, so it is not part of the document revision or History.
     */
    hybridization: primerHybridizationPolicySchema.optional(),
  })
  .readonly();
export type ProjectManifestDocument = z.infer<typeof projectManifestDocumentSchema>;

export const projectManifestSchema = z
  .strictObject({
    schemaVersion: z.literal(PROJECT_SCHEMA_VERSION),
    formatVersion: z.literal(PROJECT_FORMAT_VERSION),
    projectId: stableIdSchema,
    createdAt: timestampSchema,
    updatedAt: timestampSchema,
    documents: z.array(projectManifestDocumentSchema).max(PROJECT_LIMITS.maxDocuments).readonly(),
  })
  .readonly();
export type ProjectManifest = z.infer<typeof projectManifestSchema>;

export interface ProjectClock {
  readonly now: () => Timestamp;
}

export interface ProjectDocumentRecord {
  readonly document: Document;
  /** A gel has no command History; both fields are null for it. */
  readonly history: HistoryGraph | null;
  readonly savePoint: SavePoint | null;
  /** Unmapped legacy fields, already JSON-safe; never canonical document data. */
  readonly legacy: JsonObject | null;
  /**
   * The stored per-document analysis policy, or null for the application
   * default. A gel never carries one.
   */
  readonly hybridization?: PrimerHybridizationPolicy | null;
}

export interface ProjectUnknownEntry {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface ProjectFile {
  readonly manifest: ProjectManifest;
  readonly documents: readonly ProjectDocumentRecord[];
  readonly unknownEntries: readonly ProjectUnknownEntry[];
}

export interface ProjectDocumentInput {
  readonly document: Document;
  readonly history?: HistoryGraph | null;
  readonly savePoint?: SavePoint | null;
  readonly legacy?: JsonObject | null;
  /** Omit to preserve an existing record's policy; the project default is null. */
  readonly hybridization?: PrimerHybridizationPolicy | null;
}

export interface CreateProjectInput {
  readonly projectId: string;
  readonly documents: readonly ProjectDocumentInput[];
  readonly unknownEntries?: readonly ProjectUnknownEntry[];
}

function projectEntryPath(kind: string, documentId: string): string {
  return `${kind}/${encodeURIComponent(documentId)}.json`;
}

/**
 * The fixed container paths for one document ID. A gel payload uses the
 * `gels/` namespace so a reader can tell the kinds apart even before parsing
 * the entry; molecule documents keep `documents/` exactly as before.
 */
export function projectPathsFor(
  documentId: string,
  kind: ProjectDocumentKind = "molecule",
): {
  readonly documentPath: string;
  readonly historyPath: string;
  readonly savePointPath: string;
  readonly legacyPath: string;
} {
  return {
    documentPath: projectEntryPath(kind === "gel" ? "gels" : "documents", documentId),
    historyPath: projectEntryPath("history", documentId),
    savePointPath: projectEntryPath("savepoints", documentId),
    legacyPath: projectEntryPath("legacy", documentId),
  };
}

function documentKindOf(document: Document): ProjectDocumentKind {
  return isGelDocument(document) ? "gel" : "molecule";
}

function manifestEntryFor(record: ProjectDocumentRecord): ProjectManifestDocument {
  const kind = documentKindOf(record.document);
  const paths = projectPathsFor(record.document.documentId, kind);
  return {
    documentId: record.document.documentId,
    kind,
    name: record.document.name,
    revision: record.document.revision,
    documentPath: paths.documentPath,
    historyPath: record.history === null ? null : paths.historyPath,
    savePointPath: record.savePoint === null ? null : paths.savePointPath,
    legacyPath: record.legacy === null ? null : paths.legacyPath,
    // Reason: omit the key rather than storing null, so a project that never
    // overrode the policy keeps its pre-existing manifest shape.
    ...(record.hybridization === null || record.hybridization === undefined
      ? {}
      : { hybridization: record.hybridization }),
  };
}

function isSafeEntryPath(path: string): boolean {
  if (path.length === 0 || path.length > PROJECT_LIMITS.maxPathLength) {
    return false;
  }
  // `__proto__` is the one key that fflate's plain-object maps treat as a
  // prototype setter; accepting it would make a read entry impossible to write
  // back. Project paths always contain a `/`, so rejecting it cannot collide
  // with a declared document/history/savepoint/legacy entry.
  if (path === "__proto__") {
    return false;
  }
  // Reject Windows drive-absolute and drive-relative names (`C:/x`, `C:x`) as
  // well as POSIX absolute and backslash paths; a future extractor on Windows
  // would otherwise escape the target directory.
  if (/^[A-Za-z]:/u.test(path)) {
    return false;
  }
  if (path.startsWith("/") || path.includes("\\") || path.includes("\u0000")) {
    return false;
  }
  return path
    .split("/")
    .every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function jsonObjectIssues(value: unknown, path: string): readonly Diagnostic[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return [
      diagnostic(
        "codec.project.invalid-legacy-payload",
        path,
        "Legacy payload must be a JSON object",
      ),
    ];
  }
  return checkJsonResourceBounds(value).map((issue) =>
    diagnostic(
      "codec.project.legacy-invalid",
      issue.path === "$" ? path : `${path}${issue.path.slice(1)}`,
      issue.message,
    ),
  );
}

function manifestIssues(manifest: ProjectManifest): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  const documentIds = new Set<string>();
  const paths = new Map<string, string>();
  manifest.documents.forEach((entry, index) => {
    const path = `$.documents[${String(index)}]`;
    if (documentIds.has(entry.documentId)) {
      issues.push(
        diagnostic(
          "codec.project.duplicate-document-id",
          `${path}.documentId`,
          `Duplicate document ID ${JSON.stringify(entry.documentId)}`,
        ),
      );
    }
    documentIds.add(entry.documentId);

    const expected = {
      documentPath: projectEntryPath(entry.kind === "gel" ? "gels" : "documents", entry.documentId),
      historyPath: projectEntryPath("history", entry.documentId),
      savePointPath: projectEntryPath("savepoints", entry.documentId),
      legacyPath: projectEntryPath("legacy", entry.documentId),
    } as const;
    if (entry.kind === "gel") {
      (["historyPath", "savePointPath", "legacyPath"] as const).forEach((key) => {
        if (entry[key] !== null) {
          issues.push(
            diagnostic(
              "codec.project.gel-extra-entry",
              `${path}.${key}`,
              "A gel document has no History, save point or legacy payload; the manifest entry must be null",
            ),
          );
        }
      });
      if (entry.hybridization !== undefined) {
        issues.push(
          diagnostic(
            "codec.project.gel-extra-entry",
            `${path}.hybridization`,
            "A gel document has no hybridization policy",
          ),
        );
      }
    }
    (Object.keys(expected) as (keyof typeof expected)[]).forEach((key) => {
      const value = entry[key];
      if (value === null) {
        return;
      }
      if (value !== expected[key]) {
        issues.push(
          diagnostic(
            "codec.project.entry-name-mismatch",
            `${path}.${key}`,
            `Entry must be ${JSON.stringify(expected[key])}`,
          ),
        );
      }
      if (!isSafeEntryPath(value)) {
        issues.push(
          diagnostic(
            "codec.project.unsafe-entry",
            `${path}.${key}`,
            `Entry path ${JSON.stringify(value)} is not a safe relative container path`,
          ),
        );
      }
      const previous = paths.get(value);
      if (previous !== undefined) {
        issues.push(
          diagnostic(
            "codec.project.duplicate-entry",
            `${path}.${key}`,
            `Entry path ${JSON.stringify(value)} is already used by ${previous}`,
          ),
        );
      }
      paths.set(value, `${path}.${key}`);
    });
  });
  return issues;
}

interface ManifestIdentity {
  readonly documentId: string;
  readonly name: string;
  readonly revision: number;
}

/** Document identity must agree with the manifest entry. */
function identityIssues(
  document: ManifestIdentity,
  entry: ProjectManifestDocument,
  path: string,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (document.documentId !== entry.documentId) {
    issues.push(
      diagnostic(
        "codec.project.manifest-document-mismatch",
        `${path}.document.documentId`,
        `Document ID ${JSON.stringify(document.documentId)} does not match manifest ${JSON.stringify(entry.documentId)}`,
      ),
    );
  }
  if (document.name !== entry.name) {
    issues.push(
      diagnostic(
        "codec.project.manifest-name-mismatch",
        `${path}.document.name`,
        `Document name ${JSON.stringify(document.name)} does not match manifest ${JSON.stringify(entry.name)}`,
      ),
    );
  }
  if (document.revision !== entry.revision) {
    issues.push(
      diagnostic(
        "codec.project.manifest-revision-mismatch",
        `${path}.document.revision`,
        `Document revision ${String(document.revision)} does not match manifest ${String(entry.revision)}`,
      ),
    );
  }
  return issues;
}

function historyRecordIssues(
  record: ProjectDocumentRecord,
  entry: ProjectManifestDocument,
  path: string,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (record.history !== null) {
    if (entry.historyPath === null) {
      issues.push(
        diagnostic(
          "codec.project.undeclared-history",
          `${path}.history`,
          "History is present but the manifest declares no history entry",
        ),
      );
    }
    const parsedHistory = parseHistoryGraph(record.history);
    if (!parsedHistory.ok) {
      issues.push(...rebaseDiagnostics(parsedHistory.diagnostics, `${path}.history`));
      return issues;
    }
    if (parsedHistory.value.documentId !== entry.documentId) {
      issues.push(
        diagnostic(
          "codec.project.history-document-mismatch",
          `${path}.history.documentId`,
          "History graph must belong to the manifest document",
        ),
      );
    }
    const current = parsedHistory.value.events.find(
      (event) => event.id === parsedHistory.value.currentEventId,
    );
    if (current !== undefined && current.revision !== entry.revision) {
      issues.push(
        diagnostic(
          "codec.project.history-revision-mismatch",
          `${path}.history.currentEventId`,
          `Current history revision ${String(current.revision)} must equal document revision ${String(entry.revision)}`,
        ),
      );
    }
    return issues;
  }
  if (entry.historyPath !== null) {
    issues.push(
      diagnostic(
        "codec.project.missing-history",
        `${path}.history`,
        "Manifest declares a history entry but the project carries none",
      ),
    );
  }
  return issues;
}

function savePointRecordIssues(
  record: ProjectDocumentRecord,
  entry: ProjectManifestDocument,
  path: string,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (record.savePoint !== null) {
    if (entry.savePointPath === null) {
      issues.push(
        diagnostic(
          "codec.project.undeclared-savepoint",
          `${path}.savePoint`,
          "Save point is present but the manifest declares no save-point entry",
        ),
      );
    }
    const parsedSavePoint = savePointSchema.safeParse(record.savePoint);
    if (!parsedSavePoint.success) {
      issues.push(...rebaseDiagnostics(fromZodError(parsedSavePoint.error), `${path}.savePoint`));
      return issues;
    }
    if (parsedSavePoint.data.documentId !== entry.documentId) {
      issues.push(
        diagnostic(
          "codec.project.savepoint-document-mismatch",
          `${path}.savePoint.documentId`,
          "Save point must belong to the manifest document",
        ),
      );
    }
    if (parsedSavePoint.data.revision !== entry.revision) {
      issues.push(
        diagnostic(
          "codec.project.savepoint-revision-mismatch",
          `${path}.savePoint.revision`,
          `Save point revision ${String(parsedSavePoint.data.revision)} must equal document revision ${String(entry.revision)}`,
        ),
      );
    }
    const expectedFingerprint = historyFingerprintOrUndefined(record.history);
    if (
      expectedFingerprint !== undefined &&
      parsedSavePoint.data.historyFingerprint !== expectedFingerprint
    ) {
      issues.push(
        diagnostic(
          "codec.project.savepoint-history-fingerprint-mismatch",
          `${path}.savePoint.historyFingerprint`,
          "Save point History fingerprint must match the document's validated History graph",
        ),
      );
    }
    return issues;
  }
  if (entry.savePointPath !== null) {
    issues.push(
      diagnostic(
        "codec.project.missing-savepoint",
        `${path}.savePoint`,
        "Manifest declares a save-point entry but the project carries none",
      ),
    );
  }
  return issues;
}

function legacyRecordIssues(
  record: ProjectDocumentRecord,
  entry: ProjectManifestDocument,
  path: string,
): Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (record.legacy !== null) {
    if (entry.legacyPath === null) {
      issues.push(
        diagnostic(
          "codec.project.undeclared-legacy",
          `${path}.legacy`,
          "Legacy payload is present but the manifest declares no legacy entry",
        ),
      );
    }
    issues.push(...jsonObjectIssues(record.legacy, `${path}.legacy`));
    return issues;
  }
  if (entry.legacyPath !== null) {
    issues.push(
      diagnostic(
        "codec.project.missing-legacy",
        `${path}.legacy`,
        "Manifest declares a legacy entry but the project carries none",
      ),
    );
  }
  return issues;
}

/** True when a gel record carries an entry only a molecule record may hold. */
function gelEntryHasMoleculeExtras(record: ProjectDocumentRecord): boolean {
  return (
    record.history !== null ||
    record.savePoint !== null ||
    record.legacy !== null ||
    (record.hybridization !== null && record.hybridization !== undefined)
  );
}

function documentRecordIssues(
  record: ProjectDocumentRecord,
  entry: ProjectManifestDocument,
  path: string,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  const recordIsGel = isGelDocument(record.document);
  if ((entry.kind === "gel") !== recordIsGel) {
    return [
      diagnostic(
        "codec.project.document-kind-mismatch",
        `${path}.document`,
        `Manifest declares a ${entry.kind} document but the entry carries a ${recordIsGel ? "gel" : "molecule"}`,
      ),
    ];
  }
  if (recordIsGel) {
    const parsedGel = parseGelDocument(record.document);
    if (!parsedGel.ok) {
      return rebaseDiagnostics(parsedGel.diagnostics, `${path}.document`);
    }
    if (gelEntryHasMoleculeExtras(record)) {
      issues.push(
        diagnostic(
          "codec.project.gel-extra-entry",
          `${path}.document`,
          "A gel carries no History, save point, legacy payload or hybridization policy",
        ),
      );
    }
    issues.push(...identityIssues(parsedGel.value, entry, path));
    return issues;
  }
  const parsedDocument = parseMoleculeDocument(record.document);
  if (!parsedDocument.ok) {
    return rebaseDiagnostics(parsedDocument.diagnostics, `${path}.document`);
  }
  issues.push(...identityIssues(parsedDocument.value, entry, path));
  issues.push(
    ...historyRecordIssues(record, entry, path),
    ...savePointRecordIssues(record, entry, path),
    ...legacyRecordIssues(record, entry, path),
  );
  return issues;
}

function unknownEntriesIssues(
  unknownEntries: readonly ProjectUnknownEntry[],
  manifest: ProjectManifest,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  const known = new Set<string>([PROJECT_MANIFEST_PATH]);
  manifest.documents.forEach((entry) => {
    [entry.documentPath, entry.historyPath, entry.savePointPath, entry.legacyPath].forEach(
      (path) => {
        if (path !== null) {
          known.add(path);
        }
      },
    );
  });
  const seen = new Set<string>();
  unknownEntries.forEach((entry, index) => {
    const path = `$.unknownEntries[${String(index)}]`;
    if (!isSafeEntryPath(entry.path) || entry.path.endsWith("/")) {
      issues.push(
        diagnostic(
          "codec.project.unsafe-entry",
          `${path}.path`,
          `Unknown entry path ${JSON.stringify(entry.path)} is not a safe relative container path`,
        ),
      );
    }
    if (entry.path === PROJECT_MANIFEST_PATH || known.has(entry.path)) {
      issues.push(
        diagnostic(
          "codec.project.duplicate-entry",
          `${path}.path`,
          `Unknown entry ${JSON.stringify(entry.path)} collides with a declared entry`,
        ),
      );
    }
    if (seen.has(entry.path)) {
      issues.push(
        diagnostic(
          "codec.project.duplicate-entry",
          `${path}.path`,
          `Duplicate unknown entry ${JSON.stringify(entry.path)}`,
        ),
      );
    }
    seen.add(entry.path);
    if (entry.bytes.length > PROJECT_LIMITS.maxEntryBytes) {
      issues.push(
        diagnostic(
          "codec.project.entry-too-large",
          `${path}.bytes`,
          `Unknown entry is ${String(entry.bytes.length)} bytes; the limit is ${String(PROJECT_LIMITS.maxEntryBytes)}`,
        ),
      );
    }
  });
  return issues;
}

export function projectFileIssues(file: ProjectFile): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  const parsedManifest = projectManifestSchema.safeParse(file.manifest);
  if (!parsedManifest.success) {
    issues.push(...rebaseDiagnostics(fromZodError(parsedManifest.error), "$.manifest"));
    return issues;
  }
  const manifest = parsedManifest.data;
  issues.push(...rebaseDiagnostics(manifestIssues(manifest), "$.manifest"));
  if (file.documents.length !== manifest.documents.length) {
    issues.push(
      diagnostic(
        "codec.project.document-count-mismatch",
        "$.documents",
        `Project carries ${String(file.documents.length)} documents but the manifest declares ${String(manifest.documents.length)}`,
      ),
    );
    return issues;
  }
  file.documents.forEach((record, index) => {
    const entry = manifest.documents[index];
    if (entry === undefined) {
      return;
    }
    issues.push(...documentRecordIssues(record, entry, `$.documents[${String(index)}]`));
  });
  let declaredEntries = 1;
  manifest.documents.forEach((entry) => {
    declaredEntries += 1;
    if (entry.historyPath !== null) {
      declaredEntries += 1;
    }
    if (entry.savePointPath !== null) {
      declaredEntries += 1;
    }
    if (entry.legacyPath !== null) {
      declaredEntries += 1;
    }
  });
  if (declaredEntries + file.unknownEntries.length > PROJECT_LIMITS.maxEntries) {
    issues.push(
      diagnostic(
        "codec.project.too-many-entries",
        "$.unknownEntries",
        `Project would write ${String(declaredEntries + file.unknownEntries.length)} entries; the limit is ${String(PROJECT_LIMITS.maxEntries)}`,
      ),
    );
  }
  issues.push(...unknownEntriesIssues(file.unknownEntries, manifest));
  return issues;
}

function normalizedDocument(
  candidate: ProjectDocumentInput,
  path: string,
  issues: Diagnostic[],
): Document | null {
  if (isGelDocument(candidate.document)) {
    const parsedGel = parseGelDocument(candidate.document);
    if (!parsedGel.ok) {
      issues.push(...rebaseDiagnostics(parsedGel.diagnostics, `${path}.document`));
      return null;
    }
    if (
      candidate.history != null ||
      candidate.savePoint != null ||
      candidate.legacy != null ||
      candidate.hybridization != null
    ) {
      issues.push(
        diagnostic(
          "codec.project.gel-extra-entry",
          `${path}.document`,
          "A gel has no History, save point, legacy payload or hybridization policy to store",
        ),
      );
    }
    return parsedGel.value;
  }
  const parsedDocument = parseMoleculeDocument(candidate.document);
  if (!parsedDocument.ok) {
    issues.push(...rebaseDiagnostics(parsedDocument.diagnostics, `${path}.document`));
    return null;
  }
  return parsedDocument.value;
}

function candidateHistoryIssues(
  history: HistoryGraph | null,
  documentId: string,
  path: string,
  issues: Diagnostic[],
): void {
  if (history === null) {
    return;
  }
  const parsedHistory = parseHistoryGraph(history);
  if (!parsedHistory.ok) {
    issues.push(...rebaseDiagnostics(parsedHistory.diagnostics, `${path}.history`));
    return;
  }
  if (parsedHistory.value.documentId !== documentId) {
    issues.push(
      diagnostic(
        "codec.project.history-document-mismatch",
        `${path}.history.documentId`,
        "History graph must belong to the document",
      ),
    );
  }
}

function candidateSavePoint(
  candidate: ProjectDocumentInput,
  document: Document,
  history: HistoryGraph | null,
  savedAt: Timestamp,
  path: string,
  issues: Diagnostic[],
): SavePoint {
  const expectedFingerprint = historyFingerprintOrUndefined(history);
  const savePoint =
    candidate.savePoint === undefined || candidate.savePoint === null
      ? {
          documentId: document.documentId,
          revision: document.revision,
          historyFingerprint: expectedFingerprint ?? null,
          savedAt,
          formatId: PROJECT_FORMAT_ID,
        }
      : candidate.savePoint;
  const parsedSavePoint = savePointSchema.safeParse(savePoint);
  if (!parsedSavePoint.success) {
    issues.push(...rebaseDiagnostics(fromZodError(parsedSavePoint.error), `${path}.savePoint`));
    return savePoint;
  }
  if (
    parsedSavePoint.data.documentId !== document.documentId ||
    parsedSavePoint.data.revision !== document.revision
  ) {
    issues.push(
      diagnostic(
        "codec.project.savepoint-revision-mismatch",
        `${path}.savePoint`,
        "Save point must match the document ID and revision it records",
      ),
    );
  }
  if (
    expectedFingerprint !== undefined &&
    parsedSavePoint.data.historyFingerprint !== expectedFingerprint
  ) {
    issues.push(
      diagnostic(
        "codec.project.savepoint-history-fingerprint-mismatch",
        `${path}.savePoint.historyFingerprint`,
        "Save point History fingerprint must match the document's validated History graph",
      ),
    );
  }
  return savePoint;
}

function candidateRecord(
  candidate: ProjectDocumentInput,
  document: Document,
  history: HistoryGraph | null,
  savePoint: SavePoint,
  path: string,
  issues: Diagnostic[],
): ProjectDocumentRecord {
  const legacy = candidate.legacy ?? null;
  if (legacy !== null) {
    issues.push(...jsonObjectIssues(legacy, `${path}.legacy`));
  }
  return { document, history, savePoint, legacy, hybridization: candidate.hybridization ?? null };
}

/**
 * Build a validated project file. `createdAt` and `updatedAt` come from the
 * supplied clock; every other timestamp is part of the input, so a deterministic
 * clock yields deterministic bytes.
 */
export function createProjectFile(
  input: CreateProjectInput,
  clock: ProjectClock,
): CodecResult<ProjectFile> {
  const issues: Diagnostic[] = [];
  const savedAt = clock.now();
  const documents: ProjectDocumentRecord[] = [];
  const entries: ProjectManifestDocument[] = [];
  const documentIds = new Set<string>();

  input.documents.forEach((candidate, index) => {
    const path = `$.documents[${String(index)}]`;
    const document = normalizedDocument(candidate, path, issues);
    if (document === null) {
      return;
    }
    if (documentIds.has(document.documentId)) {
      issues.push(
        diagnostic(
          "codec.project.duplicate-document-id",
          `${path}.document.documentId`,
          `Duplicate document ID ${JSON.stringify(document.documentId)}`,
        ),
      );
      return;
    }
    documentIds.add(document.documentId);

    if (isGelDocument(document)) {
      const gelRecord: ProjectDocumentRecord = {
        document,
        history: null,
        savePoint: null,
        legacy: null,
      };
      documents.push(gelRecord);
      entries.push(manifestEntryFor(gelRecord));
      return;
    }

    const history = candidate.history ?? null;
    candidateHistoryIssues(history, document.documentId, path, issues);
    const historyValid = history === null || parseHistoryGraph(history).ok;
    const reconciled = historyValid
      ? reconcileNativePersistence(document, history, { phase: "write" })
      : { document, history };
    const savePoint = candidateSavePoint(
      candidate,
      reconciled.document,
      reconciled.history,
      savedAt,
      path,
      issues,
    );
    const record = candidateRecord(
      candidate,
      reconciled.document,
      reconciled.history,
      savePoint,
      path,
      issues,
    );
    documents.push(record);
    entries.push(manifestEntryFor(record));
  });

  const manifest: ProjectManifest = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    formatVersion: PROJECT_FORMAT_VERSION,
    projectId: input.projectId,
    createdAt: savedAt,
    updatedAt: savedAt,
    documents: entries,
  };
  const file: ProjectFile = {
    manifest,
    documents,
    unknownEntries: input.unknownEntries ?? [],
  };
  const fileIssues = projectFileIssues(file);
  issues.push(...fileIssues);
  if (issues.some((entry) => entry.severity === "error")) {
    return fail(issues);
  }
  return succeed(file, issues);
}

function gelExtraEntryFailure(input: ProjectDocumentInput): Diagnostic[] | null {
  if (!isGelDocument(input.document)) {
    return null;
  }
  if (
    input.history == null &&
    input.savePoint == null &&
    input.legacy == null &&
    input.hybridization == null
  ) {
    return null;
  }
  return [
    diagnostic(
      "codec.project.gel-extra-entry",
      "$.document",
      "A gel has no History, save point, legacy payload or hybridization policy to store",
    ),
  ];
}

function upsertSavePoint(
  input: ProjectDocumentInput,
  document: Document,
  history: HistoryGraph | null,
  recordIsGel: boolean,
  clock: ProjectClock,
): SavePoint | null {
  if (recordIsGel) {
    return null;
  }
  if (input.savePoint !== undefined) {
    return input.savePoint;
  }
  return {
    documentId: document.documentId,
    revision: document.revision,
    historyFingerprint: historyFingerprintOrUndefined(history) ?? null,
    savedAt: clock.now(),
    formatId: PROJECT_FORMAT_ID,
  };
}

function upsertRecord(
  input: ProjectDocumentInput,
  existing: ProjectDocumentRecord | undefined,
  recordIsGel: boolean,
  savePoint: SavePoint | null,
): ProjectDocumentRecord {
  if (recordIsGel) {
    return {
      document: input.document,
      history: null,
      savePoint: null,
      legacy: null,
      hybridization: null,
    };
  }
  return {
    document: input.document,
    history: input.history ?? null,
    savePoint,
    legacy: input.legacy === undefined ? (existing?.legacy ?? null) : input.legacy,
    // Reason: a document save normally does not carry the policy, so preserving
    // the existing record is what keeps a command-free policy write intact.
    hybridization:
      input.hybridization === undefined ? (existing?.hybridization ?? null) : input.hybridization,
  };
}

function replaceDocument(
  documents: readonly ProjectDocumentRecord[],
  existingIndex: number,
  record: ProjectDocumentRecord,
): ProjectDocumentRecord[] {
  if (existingIndex >= 0) {
    return documents.map((candidate, index) => (index === existingIndex ? record : candidate));
  }
  return [...documents, record];
}

function reconciledUpsertInput(
  input: ProjectDocumentInput,
  recordIsGel: boolean,
): ProjectDocumentInput {
  if (recordIsGel || isGelDocument(input.document)) {
    return { ...input, history: null };
  }
  const history = input.history ?? null;
  if (
    !parseMoleculeDocument(input.document).ok ||
    (history !== null && !parseHistoryGraph(history).ok)
  ) {
    return { ...input, history };
  }
  const reconciled = reconcileNativePersistence(input.document, history, { phase: "write" });
  return { ...input, document: reconciled.document, history: reconciled.history };
}

/**
 * Insert or replace one document in a project, preserving every other document
 * and every unknown entry. Used by the project repository on save. The legacy
 * payload is preserved unless the caller supplies one explicitly.
 */
export function upsertProjectDocument(
  file: ProjectFile | null,
  input: ProjectDocumentInput,
  projectId: string,
  clock: ProjectClock,
): CodecResult<ProjectFile> {
  if (file === null) {
    return createProjectFile({ projectId, documents: [input] }, clock);
  }
  const issues: Diagnostic[] = [...projectFileIssues(file)];
  if (issues.some((entry) => entry.severity === "error")) {
    return fail(issues);
  }
  if (file.manifest.projectId !== projectId) {
    return fail([
      diagnostic(
        "codec.project.project-id-mismatch",
        "$.manifest.projectId",
        `Container belongs to project ${JSON.stringify(file.manifest.projectId)}, not ${JSON.stringify(projectId)}`,
      ),
    ]);
  }
  const documentId = input.document.documentId;
  const recordIsGel = isGelDocument(input.document);
  const gelFailure = gelExtraEntryFailure(input);
  if (gelFailure !== null) {
    return fail(gelFailure);
  }
  const existingIndex = file.documents.findIndex(
    (record) => record.document.documentId === documentId,
  );
  const existing = existingIndex >= 0 ? file.documents[existingIndex] : undefined;
  const effectiveInput = reconciledUpsertInput(input, recordIsGel);
  const savePoint = upsertSavePoint(
    effectiveInput,
    effectiveInput.document,
    effectiveInput.history ?? null,
    recordIsGel,
    clock,
  );
  const record = upsertRecord(effectiveInput, existing, recordIsGel, savePoint);
  const documents = replaceDocument(file.documents, existingIndex, record);
  const nextFile: ProjectFile = {
    manifest: {
      ...file.manifest,
      updatedAt: clock.now(),
      documents: documents.map(manifestEntryFor),
    },
    documents,
    unknownEntries: file.unknownEntries,
  };
  const fileProblems = projectFileIssues(nextFile);
  issues.push(...fileProblems);
  if (fileProblems.some((entry) => entry.severity === "error")) {
    return fail(issues);
  }
  return succeed(nextFile, issues);
}

/**
 * Replace or clear one document's hybridization policy without touching its
 * document, revision, History, save point or legacy payload.
 *
 * This is the command-free write behind the document-level "Use defaults" /
 * explicit-policy control: the policy is analysis input, so it must not create
 * an undo step or a History node. A later document save preserves the stored
 * record because `upsertProjectDocument` keeps it when the input omits the
 * field. Gels never carry a policy.
 */
export function setProjectDocumentHybridization(
  file: ProjectFile,
  documentId: string,
  policy: PrimerHybridizationPolicy | null,
): CodecResult<ProjectFile> {
  const parsed = primerHybridizationPolicySchema.nullable().safeParse(policy);
  if (!parsed.success) {
    return fail(rebaseDiagnostics(fromZodError(parsed.error), "$.hybridization"));
  }
  const issues: Diagnostic[] = [...projectFileIssues(file)];
  if (issues.some((entry) => entry.severity === "error")) {
    return fail(issues);
  }
  const index = file.documents.findIndex((record) => record.document.documentId === documentId);
  const existing = index < 0 ? undefined : file.documents[index];
  if (existing === undefined) {
    return fail([
      diagnostic(
        "codec.project.document-not-found",
        "$.documents",
        `Project has no document ${JSON.stringify(documentId)}`,
      ),
    ]);
  }
  if (isGelDocument(existing.document)) {
    return fail([
      diagnostic(
        "codec.project.gel-extra-entry",
        "$.hybridization",
        "A gel document has no hybridization policy",
      ),
    ]);
  }
  const record: ProjectDocumentRecord = { ...existing, hybridization: parsed.data };
  const documents = replaceDocument(file.documents, index, record);
  const nextFile: ProjectFile = {
    manifest: { ...file.manifest, documents: documents.map(manifestEntryFor) },
    documents,
    unknownEntries: file.unknownEntries,
  };
  const problems = projectFileIssues(nextFile);
  issues.push(...problems);
  if (problems.some((entry) => entry.severity === "error")) {
    return fail(issues);
  }
  return succeed(nextFile, issues);
}

interface ZipPreflightEntry {
  readonly name: string;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly crc: number;
}

interface ZipPreflight {
  readonly entries: readonly ZipPreflightEntry[];
}

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;

type ZipEocdOutcome =
  | { readonly ok: true; readonly eocd: number }
  | { readonly ok: false; readonly issue: Diagnostic };

function findZipEocd(bytes: Uint8Array, view: DataView): ZipEocdOutcome {
  if (bytes.length > PROJECT_LIMITS.maxContainerBytes) {
    return {
      ok: false,
      issue: diagnostic(
        "codec.project.container-too-large",
        "$",
        `Container is ${String(bytes.length)} bytes; the limit is ${String(PROJECT_LIMITS.maxContainerBytes)}`,
      ),
    };
  }
  if (bytes.length < 22) {
    return {
      ok: false,
      issue: diagnostic(
        "codec.project.unreadable",
        "$",
        "Container is too short to be a ZIP archive",
      ),
    };
  }
  const earliest = Math.max(0, bytes.length - 65_557);
  for (let offset = bytes.length - 22; offset >= earliest; offset -= 1) {
    if (view.getUint32(offset, true) !== EOCD_SIGNATURE) {
      continue;
    }
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + 22 + commentLength === bytes.length) {
      return { ok: true, eocd: offset };
    }
  }
  return {
    ok: false,
    issue: diagnostic(
      "codec.project.unreadable",
      "$",
      "Container has no end-of-central-directory record; it is truncated or not a ZIP archive",
    ),
  };
}

function zip64Issue(view: DataView, eocd: number): Diagnostic | null {
  const entryCount = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    return diagnostic(
      "codec.project.zip64-unsupported",
      "$",
      "ZIP64 containers are not supported; project documents stay below 4 GiB per entry",
    );
  }
  // fflate reads the EOCD through its own backward signature scan and follows a
  // ZIP64 locator at `eocd - 20`. Rejecting both here keeps the directory that
  // was preflighted identical to the directory fflate will decompress; otherwise
  // a crafted locator or comment could route fflate to unvalidated sizes.
  if (eocd >= 20 && view.getUint32(eocd - 20, true) === ZIP64_EOCD_LOCATOR_SIGNATURE) {
    return diagnostic(
      "codec.project.zip64-unsupported",
      "$",
      "Container carries a ZIP64 end-of-central-directory locator; project containers are not ZIP64",
    );
  }
  return null;
}

function diskLayoutIssue(view: DataView, eocd: number): Diagnostic | null {
  const diskNumber = view.getUint16(eocd + 4, true);
  const centralDirectoryDisk = view.getUint16(eocd + 6, true);
  const entriesOnDisk = view.getUint16(eocd + 8, true);
  const entryCount = view.getUint16(eocd + 10, true);
  if (diskNumber !== 0 || centralDirectoryDisk !== 0 || entriesOnDisk !== entryCount) {
    return diagnostic(
      "codec.project.unreadable",
      "$",
      "Multi-disk ZIP archives and inconsistent entry counts are not supported",
    );
  }
  return null;
}

function duplicateEocdIssue(view: DataView, eocd: number, byteLength: number): Diagnostic | null {
  for (let offset = eocd + 1; offset <= byteLength - 22; offset += 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      return diagnostic(
        "codec.project.unreadable",
        "$",
        "Container comment contains an end-of-central-directory signature; the archive end record is ambiguous",
      );
    }
  }
  return null;
}

function centralBoundsIssue(view: DataView, eocd: number): Diagnostic | null {
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  if (centralOffset + centralSize !== eocd) {
    return diagnostic(
      "codec.project.unreadable",
      "$",
      "Central directory does not end at the end-of-central-directory record",
    );
  }
  const entryCount = view.getUint16(eocd + 10, true);
  if (entryCount > PROJECT_LIMITS.maxEntries) {
    return diagnostic(
      "codec.project.too-many-entries",
      "$",
      `Container has ${String(entryCount)} entries; the limit is ${String(PROJECT_LIMITS.maxEntries)}`,
    );
  }
  return null;
}

function entryPathIssue(
  name: string,
  flags: number,
  method: number,
  index: number,
  names: ReadonlySet<string>,
): Diagnostic | null {
  if ((flags & FLAG_ENCRYPTED) !== 0) {
    return diagnostic(
      "codec.project.encrypted-entry",
      `$.entries[${String(index)}]`,
      `Entry ${JSON.stringify(name)} is encrypted; project containers are never encrypted at the ZIP layer`,
    );
  }
  if (method !== 0 && method !== 8) {
    return diagnostic(
      "codec.project.unsupported-compression",
      `$.entries[${String(index)}]`,
      `Entry ${JSON.stringify(name)} uses compression method ${String(method)}; only stored and deflate are accepted`,
    );
  }
  if (name.endsWith("/")) {
    return diagnostic(
      "codec.project.directory-entry",
      `$.entries[${String(index)}]`,
      `Container entry ${JSON.stringify(name)} is a directory; project containers store files only`,
    );
  }
  if (!isSafeEntryPath(name)) {
    return diagnostic(
      "codec.project.unsafe-entry",
      `$.entries[${String(index)}]`,
      `Entry name ${JSON.stringify(name)} is not a safe relative container path`,
    );
  }
  if (names.has(name)) {
    return diagnostic(
      "codec.project.duplicate-entry",
      `$.entries[${String(index)}]`,
      `Container has more than one entry named ${JSON.stringify(name)}`,
    );
  }
  return null;
}

function entrySizeIssue(name: string, uncompressedSize: number, index: number): Diagnostic | null {
  const path = `$.entries[${String(index)}]`;
  if (uncompressedSize > PROJECT_LIMITS.maxEntryBytes) {
    return diagnostic(
      "codec.project.entry-too-large",
      path,
      `Entry ${JSON.stringify(name)} declares ${String(uncompressedSize)} bytes; the limit is ${String(PROJECT_LIMITS.maxEntryBytes)}`,
    );
  }
  if (name === PROJECT_MANIFEST_PATH && uncompressedSize > PROJECT_LIMITS.maxManifestBytes) {
    return diagnostic(
      "codec.project.manifest-too-large",
      path,
      `Entry ${JSON.stringify(name)} declares ${String(uncompressedSize)} bytes; the manifest limit is ${String(PROJECT_LIMITS.maxManifestBytes)}`,
    );
  }
  return null;
}

function entryRatioIssue(
  name: string,
  compressedSize: number,
  uncompressedSize: number,
  index: number,
): Diagnostic | null {
  if (uncompressedSize <= PROJECT_LIMITS.compressionRatioFloorBytes) {
    return null;
  }
  if (
    compressedSize !== 0 &&
    uncompressedSize / compressedSize <= PROJECT_LIMITS.maxCompressionRatio
  ) {
    return null;
  }
  return diagnostic(
    "codec.project.compression-ratio",
    `$.entries[${String(index)}]`,
    compressedSize === 0
      ? `Entry ${JSON.stringify(name)} declares ${String(uncompressedSize)} uncompressed bytes with no compressed data`
      : `Entry ${JSON.stringify(name)} expands ${String(Math.round(uncompressedSize / compressedSize))}:1; the limit is ${String(PROJECT_LIMITS.maxCompressionRatio)}:1`,
  );
}

interface ZipEntryHeader {
  readonly flags: number;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly next: number;
  readonly name: string;
}

type ZipEntryOutcome =
  | { readonly ok: true; readonly header: ZipEntryHeader }
  | { readonly ok: false; readonly issue: Diagnostic };

function readCentralEntry(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  eocd: number,
  decoder: InstanceType<typeof TextDecoder>,
  names: Set<string>,
  index: number,
): ZipEntryOutcome {
  const entryPath = `$.entries[${String(index)}]`;
  if (offset + 46 > eocd || view.getUint32(offset, true) !== CENTRAL_SIGNATURE) {
    return {
      ok: false,
      issue: diagnostic("codec.project.unreadable", entryPath, "Malformed central-directory entry"),
    };
  }
  const flags = view.getUint16(offset + 8, true);
  const method = view.getUint16(offset + 10, true);
  const crc = view.getUint32(offset + 16, true);
  const compressedSize = view.getUint32(offset + 20, true);
  const uncompressedSize = view.getUint32(offset + 24, true);
  const nameLength = view.getUint16(offset + 28, true);
  const extraLength = view.getUint16(offset + 30, true);
  const commentLength = view.getUint16(offset + 32, true);
  const next = offset + 46 + nameLength + extraLength + commentLength;
  if (next > eocd) {
    return {
      ok: false,
      issue: diagnostic(
        "codec.project.unreadable",
        entryPath,
        "Central-directory entry extends past the central directory",
      ),
    };
  }
  const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
  let name: string;
  try {
    name = decoder.decode(nameBytes);
  } catch {
    return {
      ok: false,
      issue: diagnostic(
        "codec.project.unreadable",
        `${entryPath}.name`,
        `Entry name is not valid UTF-8${(flags & FLAG_UTF8) === 0 ? " and carries no UTF-8 flag" : ""}`,
      ),
    };
  }
  const pathIssue = entryPathIssue(name, flags, method, index, names);
  if (pathIssue !== null) {
    return { ok: false, issue: pathIssue };
  }
  const sizeIssue = entrySizeIssue(name, uncompressedSize, index);
  if (sizeIssue !== null) {
    return { ok: false, issue: sizeIssue };
  }
  const ratioIssue = entryRatioIssue(name, compressedSize, uncompressedSize, index);
  if (ratioIssue !== null) {
    return { ok: false, issue: ratioIssue };
  }
  names.add(name);
  return {
    ok: true,
    header: { flags, method, crc, compressedSize, uncompressedSize, next, name },
  };
}

function declaredTotalIssue(entries: readonly ZipPreflightEntry[]): Diagnostic | null {
  const declaredTotal = entries.reduce((total, entry) => total + entry.uncompressedSize, 0);
  if (declaredTotal <= PROJECT_LIMITS.maxTotalUncompressedBytes) {
    return null;
  }
  return diagnostic(
    "codec.project.container-too-large",
    "$",
    `Container declares ${String(declaredTotal)} uncompressed bytes; the limit is ${String(PROJECT_LIMITS.maxTotalUncompressedBytes)}`,
  );
}

function readZipPreflight(bytes: Uint8Array, diagnostics: Diagnostic[]): ZipPreflight | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdResult = findZipEocd(bytes, view);
  if (!eocdResult.ok) {
    diagnostics.push(eocdResult.issue);
    return null;
  }
  const eocd = eocdResult.eocd;
  const structureIssue =
    zip64Issue(view, eocd) ??
    diskLayoutIssue(view, eocd) ??
    duplicateEocdIssue(view, eocd, bytes.length) ??
    centralBoundsIssue(view, eocd);
  if (structureIssue !== null) {
    diagnostics.push(structureIssue);
    return null;
  }

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: ZipPreflightEntry[] = [];
  const names = new Set<string>();
  const entryCount = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  for (let index = 0; index < entryCount; index += 1) {
    const outcome = readCentralEntry(bytes, view, offset, eocd, decoder, names, index);
    if (!outcome.ok) {
      diagnostics.push(outcome.issue);
      return null;
    }
    offset = outcome.header.next;
    entries.push({
      name: outcome.header.name,
      compressedSize: outcome.header.compressedSize,
      uncompressedSize: outcome.header.uncompressedSize,
      crc: outcome.header.crc,
    });
  }

  if (offset !== eocd) {
    diagnostics.push(
      diagnostic(
        "codec.project.unreadable",
        "$",
        "Central directory contains trailing data before the end record",
      ),
    );
    return null;
  }
  const totalIssue = declaredTotalIssue(entries);
  if (totalIssue !== null) {
    diagnostics.push(totalIssue);
    return null;
  }
  return { entries };
}

function decodeUtf8Text(bytes: Uint8Array, path: string): CodecResult<string> {
  try {
    return succeed(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return fail([diagnostic("codec.project.invalid-json", path, "Entry is not valid UTF-8 text")]);
  }
}

function parseJsonEntry(bytes: Uint8Array, path: string): CodecResult<unknown> {
  const text = decodeUtf8Text(bytes, path);
  if (!text.ok) {
    return text;
  }
  try {
    return succeed(JSON.parse(text.value) as unknown);
  } catch (error) {
    return fail([
      diagnostic(
        "codec.project.invalid-json",
        path,
        `Entry is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      ),
    ]);
  }
}

/** An entry read that either produced a value or a refusal to report. */
type EntryRead<T> = { readonly value: T } | { readonly diagnostics: readonly Diagnostic[] };

function readEntryJson(
  unzipped: Readonly<Record<string, Uint8Array>>,
  path: string,
): CodecResult<unknown> {
  const bytes = unzipped[path];
  if (bytes === undefined) {
    return fail([
      diagnostic(
        "codec.project.missing-entry",
        `$.${path}`,
        `Manifest declares ${JSON.stringify(path)} but the container has no such entry`,
      ),
    ]);
  }
  return parseJsonEntry(bytes, `$.${path}`);
}

function readHistoryEntry(
  entry: ProjectManifestDocument,
  unzipped: Readonly<Record<string, Uint8Array>>,
): EntryRead<HistoryGraph | null> {
  if (entry.historyPath === null) {
    return { value: null };
  }
  const historyJson = readEntryJson(unzipped, entry.historyPath);
  if (!historyJson.ok) {
    return { diagnostics: historyJson.diagnostics };
  }
  const parsedHistory = parseHistoryGraph(historyJson.value);
  if (!parsedHistory.ok) {
    return {
      diagnostics: rebaseDiagnostics(parsedHistory.diagnostics, `$.${entry.historyPath}`),
    };
  }
  return { value: parsedHistory.value };
}

/** Persisted save-point metadata; the runtime History fingerprint is derived. */
const persistedSavePointSchema = z
  .strictObject({
    documentId: stableIdSchema,
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    savedAt: timestampSchema,
    formatId: stableIdSchema,
  })
  .readonly();
type PersistedSavePoint = z.infer<typeof persistedSavePointSchema>;

function persistedSavePoint(savePoint: SavePoint): PersistedSavePoint {
  return {
    documentId: savePoint.documentId,
    revision: savePoint.revision,
    savedAt: savePoint.savedAt,
    formatId: savePoint.formatId,
  };
}

function runtimeSavePoint(
  persisted: PersistedSavePoint | null,
  history: HistoryGraph | null,
): SavePoint | null {
  if (persisted === null) {
    return null;
  }
  return {
    ...persisted,
    historyFingerprint: historyFingerprint(history),
  };
}

function readSavePointEntry(
  entry: ProjectManifestDocument,
  unzipped: Readonly<Record<string, Uint8Array>>,
): EntryRead<PersistedSavePoint | null> {
  if (entry.savePointPath === null) {
    return { value: null };
  }
  const savePointJson = readEntryJson(unzipped, entry.savePointPath);
  if (!savePointJson.ok) {
    return { diagnostics: savePointJson.diagnostics };
  }
  const parsedSavePoint = persistedSavePointSchema.safeParse(savePointJson.value);
  if (!parsedSavePoint.success) {
    return {
      diagnostics: rebaseDiagnostics(
        fromZodError(parsedSavePoint.error),
        `$.${entry.savePointPath}`,
      ),
    };
  }
  return { value: parsedSavePoint.data };
}

function readLegacyEntry(
  entry: ProjectManifestDocument,
  unzipped: Readonly<Record<string, Uint8Array>>,
): EntryRead<JsonObject | null> {
  if (entry.legacyPath === null) {
    return { value: null };
  }
  const legacyJson = readEntryJson(unzipped, entry.legacyPath);
  if (!legacyJson.ok) {
    return { diagnostics: legacyJson.diagnostics };
  }
  const legacyProblems = jsonObjectIssues(legacyJson.value, `$.${entry.legacyPath}`);
  if (legacyProblems.some((entryIssue) => entryIssue.severity === "error")) {
    return { diagnostics: legacyProblems };
  }
  return { value: legacyJson.value as JsonObject };
}

function declaredPathsFor(manifest: ProjectManifest): Set<string> {
  const declaredPaths = new Set<string>([PROJECT_MANIFEST_PATH]);
  for (const entry of manifest.documents) {
    declaredPaths.add(entry.documentPath);
    if (entry.historyPath !== null) {
      declaredPaths.add(entry.historyPath);
    }
    if (entry.savePointPath !== null) {
      declaredPaths.add(entry.savePointPath);
    }
    if (entry.legacyPath !== null) {
      declaredPaths.add(entry.legacyPath);
    }
  }
  return declaredPaths;
}

/** Decode one manifest document entry and its optional companion entries. */
function documentRecordFor(
  entry: ProjectManifestDocument,
  unzipped: Readonly<Record<string, Uint8Array>>,
  diagnostics: Diagnostic[],
): ProjectDocumentRecord | null {
  const documentJson = readEntryJson(unzipped, entry.documentPath);
  if (!documentJson.ok) {
    diagnostics.push(...documentJson.diagnostics);
    return null;
  }
  if (entry.kind === "gel") {
    const parsedGel = parseGelDocument(documentJson.value);
    if (!parsedGel.ok) {
      diagnostics.push(...rebaseDiagnostics(parsedGel.diagnostics, `$.${entry.documentPath}`));
      return null;
    }
    // A gel entry is declared with no History, save point or legacy paths;
    // any such entry would already have failed `manifestIssues`.
    return {
      document: parsedGel.value,
      history: null,
      savePoint: null,
      legacy: null,
      hybridization: entry.hybridization ?? null,
    };
  }
  const parsedDocument = parseMoleculeDocument(documentJson.value);
  if (!parsedDocument.ok) {
    diagnostics.push(...rebaseDiagnostics(parsedDocument.diagnostics, `$.${entry.documentPath}`));
    return null;
  }
  const history = readHistoryEntry(entry, unzipped);
  if ("diagnostics" in history) {
    diagnostics.push(...history.diagnostics);
    return null;
  }
  const savePointEntry = readSavePointEntry(entry, unzipped);
  if ("diagnostics" in savePointEntry) {
    diagnostics.push(...savePointEntry.diagnostics);
    return null;
  }
  const legacy = readLegacyEntry(entry, unzipped);
  if ("diagnostics" in legacy) {
    diagnostics.push(...legacy.diagnostics);
    return null;
  }
  const reconciled = reconcileNativePersistence(parsedDocument.value, history.value, {
    phase: "read",
  });
  return {
    document: reconciled.document,
    history: reconciled.history,
    savePoint: runtimeSavePoint(savePointEntry.value, reconciled.history),
    legacy: legacy.value,
    hybridization: entry.hybridization ?? null,
  };
}

function verifyDecompressedEntries(
  unzipped: Readonly<Record<string, Uint8Array>>,
  entries: readonly ZipPreflightEntry[],
  diagnostics: Diagnostic[],
): boolean {
  let actualTotal = 0;
  for (const declared of entries) {
    const content = unzipped[declared.name];
    if (content === undefined) {
      diagnostics.push(
        diagnostic(
          "codec.project.unreadable",
          `$.entries[${JSON.stringify(declared.name)}]`,
          "Entry disappeared during decompression",
        ),
      );
      return false;
    }
    actualTotal += content.length;
    if (content.length !== declared.uncompressedSize) {
      diagnostics.push(
        diagnostic(
          "codec.project.unreadable",
          `$.entries[${JSON.stringify(declared.name)}]`,
          `Entry expanded to ${String(content.length)} bytes but declared ${String(declared.uncompressedSize)}`,
        ),
      );
      return false;
    }
    if (crc32(content) !== declared.crc) {
      diagnostics.push(
        diagnostic(
          "codec.project.unreadable",
          `$.entries[${JSON.stringify(declared.name)}]`,
          "Entry checksum does not match its central-directory record",
        ),
      );
      return false;
    }
  }
  if (actualTotal > PROJECT_LIMITS.maxTotalUncompressedBytes) {
    diagnostics.push(
      diagnostic(
        "codec.project.container-too-large",
        "$",
        `Container expanded to ${String(actualTotal)} bytes; the limit is ${String(PROJECT_LIMITS.maxTotalUncompressedBytes)}`,
      ),
    );
    return false;
  }
  return true;
}

/** Decode and validate `manifest.json`. */
function readManifest(
  unzipped: Readonly<Record<string, Uint8Array>>,
): CodecResult<ProjectManifest> {
  const manifestBytes = unzipped[PROJECT_MANIFEST_PATH];
  if (manifestBytes === undefined) {
    return fail([
      diagnostic(
        "codec.project.manifest-missing",
        `$.${PROJECT_MANIFEST_PATH}`,
        "Project container has no manifest.json",
      ),
    ]);
  }
  if (manifestBytes.length > PROJECT_LIMITS.maxManifestBytes) {
    return fail([
      diagnostic(
        "codec.project.manifest-invalid",
        `$.${PROJECT_MANIFEST_PATH}`,
        `manifest.json is ${String(manifestBytes.length)} bytes; the limit is ${String(PROJECT_LIMITS.maxManifestBytes)}`,
      ),
    ]);
  }
  const manifestJson = parseJsonEntry(manifestBytes, `$.${PROJECT_MANIFEST_PATH}`);
  if (!manifestJson.ok) {
    return manifestJson;
  }
  const parsedManifest = projectManifestSchema.safeParse(manifestJson.value);
  if (!parsedManifest.success) {
    return fail(
      rebaseDiagnostics(fromZodError(parsedManifest.error), `$.${PROJECT_MANIFEST_PATH}`),
    );
  }
  const manifestProblems = manifestIssues(parsedManifest.data);
  if (manifestProblems.length > 0) {
    return fail(rebaseDiagnostics(manifestProblems, `$.${PROJECT_MANIFEST_PATH}`));
  }
  return succeed(parsedManifest.data);
}

function compareNames(left: { readonly name: string }, right: { readonly name: string }): number {
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

function unknownEntriesFor(
  preflight: ZipPreflight,
  declaredPaths: ReadonlySet<string>,
  unzipped: Readonly<Record<string, Uint8Array>>,
): ProjectUnknownEntry[] {
  return preflight.entries
    .filter((entry) => !declaredPaths.has(entry.name))
    .sort(compareNames)
    .map((entry) => ({ path: entry.name, bytes: unzipped[entry.name] as Uint8Array }));
}

/**
 * Read and validate a v2 container. Any structural failure rejects the whole
 * container: there is no partially trusted project. Unknown entries are
 * returned untouched for passthrough on the next write.
 */
export function readProjectFile(bytes: Uint8Array): CodecResult<ProjectFile> {
  const diagnostics: Diagnostic[] = [];
  const preflight = readZipPreflight(bytes, diagnostics);
  if (preflight === null) {
    return fail(diagnostics);
  }

  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(bytes);
  } catch (error) {
    return fail([
      diagnostic(
        "codec.project.unreadable",
        "$",
        `Container could not be decompressed: ${error instanceof Error ? error.message : String(error)}`,
      ),
    ]);
  }

  if (!verifyDecompressedEntries(unzipped, preflight.entries, diagnostics)) {
    return fail(diagnostics);
  }
  const manifest = readManifest(unzipped);
  if (!manifest.ok) {
    return manifest;
  }
  const records: ProjectDocumentRecord[] = [];
  for (const entry of manifest.value.documents) {
    const record = documentRecordFor(entry, unzipped, diagnostics);
    if (record !== null) {
      records.push(record);
    }
  }
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }

  const file: ProjectFile = {
    manifest: manifest.value,
    documents: records,
    unknownEntries: unknownEntriesFor(preflight, declaredPathsFor(manifest.value), unzipped),
  };
  const fileProblems = projectFileIssues(file);
  diagnostics.push(...fileProblems);
  if (fileProblems.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }
  return succeed(file, diagnostics);
}

/**
 * Build a `Date` whose *local* components equal the UTC components of
 * `updatedAt`. fflate writes DOS timestamps from local getters, so passing the
 * raw instant makes identical input produce different bytes in different
 * timezones. Adjusting by the local offset keeps the archive timestamps (and
 * therefore the bytes) identical everywhere. The loop handles a DST offset
 * change between the instant and the shifted wall clock.
 */
function zipEntryTimestamp(updatedAt: Timestamp): Date {
  const utc = new Date(updatedAt);
  const target = {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth(),
    day: utc.getUTCDate(),
    hours: utc.getUTCHours(),
    minutes: utc.getUTCMinutes(),
    seconds: utc.getUTCSeconds(),
  };
  let candidate = new Date(utc.getTime());
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const shifted = new Date(utc.getTime() + candidate.getTimezoneOffset() * 60_000);
    if (
      shifted.getFullYear() === target.year &&
      shifted.getMonth() === target.month &&
      shifted.getDate() === target.day &&
      shifted.getHours() === target.hours &&
      shifted.getMinutes() === target.minutes &&
      shifted.getSeconds() === target.seconds
    ) {
      return shifted;
    }
    candidate = shifted;
  }
  return candidate;
}

/**
 * Write a validated project container.
 *
 * Entry order is fixed (manifest first, then every path in lexical order) and
 * every ZIP timestamp comes from the supplied clock, so the same `ProjectFile`
 * and clock produce byte-identical output in every local timezone. The
 * `updatedAt` manifest field is refreshed from the clock at write time.
 */
function reconcileProjectFileForWrite(file: ProjectFile): ProjectFile {
  let changed = false;
  const documents = file.documents.map((record) => {
    if (isGelDocument(record.document)) return record;
    if (!parseMoleculeDocument(record.document).ok) return record;
    if (record.history !== null && !parseHistoryGraph(record.history).ok) return record;
    const reconciled = reconcileNativePersistence(record.document, record.history, {
      phase: "write",
    });
    if (!reconciled.changed) return record;
    changed = true;
    const savePoint =
      record.savePoint === null
        ? null
        : { ...record.savePoint, historyFingerprint: historyFingerprint(reconciled.history) };
    return {
      ...record,
      document: reconciled.document,
      history: reconciled.history,
      savePoint,
    };
  });
  return changed ? { ...file, documents } : file;
}

function collectEntries(
  file: ProjectFile,
  manifest: ProjectManifest,
  issues: Diagnostic[],
): Map<string, Uint8Array> {
  const entries = new Map<string, Uint8Array>();
  entries.set(PROJECT_MANIFEST_PATH, canonicalJsonBytes(manifest));
  file.documents.forEach((record, index) => {
    const entry = manifest.documents[index];
    if (entry === undefined) {
      return;
    }
    entries.set(entry.documentPath, canonicalJsonBytes(record.document));
    if (entry.historyPath !== null && record.history !== null) {
      entries.set(entry.historyPath, canonicalJsonBytes(record.history));
    }
    if (entry.savePointPath !== null && record.savePoint !== null) {
      entries.set(entry.savePointPath, canonicalJsonBytes(persistedSavePoint(record.savePoint)));
    }
    if (entry.legacyPath !== null && record.legacy !== null) {
      entries.set(entry.legacyPath, canonicalJsonBytes(record.legacy));
    }
  });
  file.unknownEntries.forEach((unknown) => {
    if (entries.has(unknown.path)) {
      issues.push(
        diagnostic(
          "codec.project.duplicate-entry",
          `$.unknownEntries`,
          `Unknown entry ${JSON.stringify(unknown.path)} collides with a declared entry`,
        ),
      );
      return;
    }
    entries.set(unknown.path, unknown.bytes);
  });
  return entries;
}

/** Push per-entry size refusals and return the total uncompressed bytes. */
function entrySizeIssues(entries: ReadonlyMap<string, Uint8Array>, issues: Diagnostic[]): number {
  let totalUncompressedBytes = 0;
  for (const [entryPath, content] of entries) {
    if (content.length > PROJECT_LIMITS.maxEntryBytes) {
      issues.push(
        diagnostic(
          "codec.project.entry-too-large",
          `$.entries[${JSON.stringify(entryPath)}]`,
          `Entry ${JSON.stringify(entryPath)} is ${String(content.length)} bytes; the limit is ${String(PROJECT_LIMITS.maxEntryBytes)}`,
        ),
      );
    }
    if (entryPath === PROJECT_MANIFEST_PATH && content.length > PROJECT_LIMITS.maxManifestBytes) {
      issues.push(
        diagnostic(
          "codec.project.manifest-too-large",
          `$.${PROJECT_MANIFEST_PATH}`,
          `manifest.json is ${String(content.length)} bytes; the limit is ${String(PROJECT_LIMITS.maxManifestBytes)}`,
        ),
      );
    }
    totalUncompressedBytes += content.length;
  }
  return totalUncompressedBytes;
}

function compareZipPaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function zippableFrom(entries: ReadonlyMap<string, Uint8Array>, mtime: Date): Zippable {
  const zippable = Object.create(null) as Zippable;
  const sortedPaths = [...entries.keys()].sort(compareZipPaths);
  // `manifest.json` is written first so a human inspecting the archive sees the
  // index before the payload; the remaining entries are lexically ordered.
  const ordered = [
    PROJECT_MANIFEST_PATH,
    ...sortedPaths.filter((path) => path !== PROJECT_MANIFEST_PATH),
  ];
  for (const path of ordered) {
    const content = entries.get(path);
    if (content === undefined) {
      continue;
    }
    zippable[path] = [content, { mtime }];
  }
  return zippable;
}

/**
 * Write a validated project container.
 *
 * Entry order is fixed (manifest first, then every path in lexical order) and
 * every ZIP timestamp comes from the supplied clock, so the same `ProjectFile`
 * and clock produce byte-identical output in every local timezone. The
 * `updatedAt` manifest field is refreshed from the clock at write time.
 */
export function writeProjectFile(file: ProjectFile, clock: ProjectClock): CodecResult<Uint8Array> {
  const reconciledFile = reconcileProjectFileForWrite(file);
  const issues = [...projectFileIssues(reconciledFile)];
  if (issues.some((entry) => entry.severity === "error")) {
    return fail(issues);
  }

  const updatedAt = clock.now();
  const manifest: ProjectManifest = {
    ...reconciledFile.manifest,
    updatedAt,
  };
  const entries = collectEntries(reconciledFile, manifest, issues);
  const totalUncompressedBytes = entrySizeIssues(entries, issues);
  if (totalUncompressedBytes > PROJECT_LIMITS.maxTotalUncompressedBytes) {
    issues.push(
      diagnostic(
        "codec.project.container-too-large",
        "$",
        `Project would write ${String(totalUncompressedBytes)} uncompressed bytes; the limit is ${String(PROJECT_LIMITS.maxTotalUncompressedBytes)}`,
      ),
    );
  }
  if (issues.some((entry) => entry.severity === "error")) {
    return fail(issues);
  }

  const zippable = zippableFrom(entries, zipEntryTimestamp(updatedAt));

  let output: Uint8Array;
  try {
    output = zipSync(zippable, { level: 6 });
  } catch (error) {
    return fail([
      diagnostic(
        "codec.project.write-failed",
        "$",
        `Container could not be written: ${error instanceof Error ? error.message : String(error)}`,
      ),
    ]);
  }
  if (output.length > PROJECT_LIMITS.maxContainerBytes) {
    return fail([
      diagnostic(
        "codec.project.container-too-large",
        "$",
        `Encoded container is ${String(output.length)} bytes; the limit is ${String(PROJECT_LIMITS.maxContainerBytes)}`,
      ),
    ]);
  }
  if (issues.some((entry) => entry.severity === "warning")) {
    return succeed(output, issues);
  }
  return succeed(output);
}

/**
 * Convenience accessor used by the repository and by legacy import. Returns
 * `null` rather than throwing when the ID is absent.
 */
export function projectDocumentRecord(
  file: ProjectFile,
  documentId: string,
): ProjectDocumentRecord | null {
  return file.documents.find((record) => record.document.documentId === documentId) ?? null;
}
