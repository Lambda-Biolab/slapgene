/**
 * Single document authority.
 *
 * The authority owns the only mutation seam for the documents it holds. Every
 * accepted mutation, undo and redo goes through `commit`, which validates the
 * complete candidate document and History DAG against the frozen core
 * contracts before publishing a `TransactionResult`.
 *
 * Revision is a monotonic biological transaction counter. Undo/redo restore
 * the complete content of an earlier state but commit it at a new revision;
 * revision never runs backwards and no parallel revision authority exists.
 */
import * as z from "zod";

import {
  commandAgainstDocumentIssues,
  parseDocumentCommand,
  type AddFeatureOperation,
  type AddPrimerOperation,
  type AddTranslationOperation,
  type CompoundOperation,
  type DeleteOperation,
  type DocumentCommand,
  type DocumentOperation,
  type InsertOperation,
  type MutationOperation,
  type RemoveFeatureOperation,
  type RemovePrimerOperation,
  type RemoveTranslationOperation,
  type ReplaceOperation,
  type ReverseComplementOperation,
  type SetDocumentPropertiesOperation,
  type SetMethylationOperation,
  type SetTopologyOperation,
  type UpdateFeatureOperation,
  type UpdatePrimerOperation,
  type UpdateTranslationOperation,
} from "./command.js";
import {
  documentIssues,
  moleculeDocumentSchema,
  parseMoleculeDocument,
  type MoleculeDocument,
} from "./document.js";
import {
  editDelete,
  editInsert,
  editReplace,
  editReverseComplement,
  type SequenceEditOutcome,
} from "./editing.js";
import {
  appendSnapshotEvent,
  createRootHistory,
  currentSnapshotDocument,
  type HistoryClock,
} from "./history-runtime.js";
import {
  historyGraphIssues,
  historyGraphSchema,
  parseHistoryGraph,
  type HistoryGraph,
} from "./history.js";
import {
  eraseHistoryGraphEventAndAncestors,
  trimHistoryGraphByDepth,
  type HistoryRetentionFailure,
  type HistoryRetentionResult,
  type HistoryRetentionSuccess,
} from "./history-retention.js";
import { checkJsonResourceBounds, type JsonObject } from "./json.js";
import {
  displayTextSchema,
  revisionSchema,
  stableIdSchema,
  timestampSchema,
  type StableId,
  type Timestamp,
} from "./scalars.js";
import { spanLength, type Span } from "./span.js";
import {
  transactionResultIssues,
  type AcceptedTransaction,
  type RejectedTransaction,
  type TransactionResult,
  type TransactionRejectionReason,
} from "./transaction.js";
import {
  diagnostic,
  fromZodError,
  hasError,
  rebaseDiagnostics,
  type Diagnostic,
  type ValidationResult,
} from "./validation.js";
import { deepEqualJson, deepFreeze } from "./runtime/stable-json.js";

const MAX_UNDO_DEPTH = 10_000;
const MAX_REPLAY_IDS = 100_000;
const MAX_CHECKPOINT_DOCUMENTS = 1_000;
const MAX_HISTORY_EVENTS = 10_000;
const CHECKPOINT_SCHEMA_VERSION = 3 as const;

export interface AuthoritySeed {
  readonly document: MoleculeDocument;
  /** Omit to seed a fresh root, pass `null` to keep a document without History. */
  readonly history?: HistoryGraph | null;
}

export interface AuthorityOptions {
  readonly authorityId?: string;
  readonly author?: string;
  readonly now?: () => Timestamp;
  readonly idFactory?: (prefix: string) => string;
  readonly maxUndoDepth?: number;
}

export interface SelectionState {
  readonly documentId: string;
  readonly surfaceId: string;
  readonly spans: readonly Span[];
  readonly caret: number | null;
}

const managementEntrySchema = z
  .strictObject({
    history: historyGraphSchema.nullable(),
    revision: revisionSchema,
  })
  .readonly();

const checkpointDocumentSchema = z
  .strictObject({
    document: moleculeDocumentSchema,
    history: historyGraphSchema.nullable(),
    undo: z.array(moleculeDocumentSchema).max(MAX_UNDO_DEPTH).readonly(),
    redo: z.array(moleculeDocumentSchema).max(MAX_UNDO_DEPTH).readonly(),
    managementUndo: z.array(managementEntrySchema).max(MAX_UNDO_DEPTH).readonly(),
    managementRedo: z.array(managementEntrySchema).max(MAX_UNDO_DEPTH).readonly(),
  })
  .readonly();

const checkpointSchema = z
  .strictObject({
    schemaVersion: z.literal(CHECKPOINT_SCHEMA_VERSION),
    authorityId: stableIdSchema,
    sequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    documents: z.array(checkpointDocumentSchema).max(MAX_CHECKPOINT_DOCUMENTS).readonly(),
    appliedTransactionIds: z.array(stableIdSchema).max(MAX_REPLAY_IDS).readonly(),
  })
  .readonly();

export type AuthorityCheckpoint = z.infer<typeof checkpointSchema>;

interface DocumentEntry {
  document: MoleculeDocument;
  history: HistoryGraph | null;
  undo: UndoEntry[];
  redo: UndoEntry[];
  managementUndo: HistoryManagementEntry[];
  managementRedo: HistoryManagementEntry[];
  readonly selections: Map<string, SelectionState>;
}

interface UndoEntry {
  readonly document: MoleculeDocument;
}

interface HistoryManagementEntry {
  readonly history: HistoryGraph | null;
  readonly revision: number;
}

interface ResolvedOptions {
  readonly author: string;
  readonly now: () => Timestamp;
  readonly idFactory: ((prefix: string) => string) | null;
  readonly maxUndoDepth: number;
}

interface EnvelopeIds {
  readonly commandId: string;
  readonly transactionId: string;
  readonly documentId: string;
}

let authoritySerial = 0;

function defaultAuthorityId(): string {
  authoritySerial += 1;
  return `authority-${Date.now().toString(36)}-${authoritySerial.toString(36)}`;
}

function authorityIdIssues(authorityId: string): readonly Diagnostic[] {
  if (stableIdSchema.safeParse(authorityId).success) {
    return [];
  }
  return [
    diagnostic(
      "authority.invalid-authority-id",
      "$.authorityId",
      "authorityId must be a non-empty token without whitespace",
    ),
  ];
}

function authorIssues(author: string): readonly Diagnostic[] {
  if (displayTextSchema.safeParse(author).success) {
    return [];
  }
  return [diagnostic("authority.invalid-author", "$.author", "author must be display text")];
}

interface ClockResolution {
  readonly now: () => Timestamp;
  readonly issues: readonly Diagnostic[];
}

function resolveClock(options: AuthorityOptions | undefined): ClockResolution {
  const now = options?.now ?? ((): Timestamp => new Date().toISOString());
  let probe: Timestamp;
  try {
    probe = now();
  } catch {
    return {
      now,
      issues: [diagnostic("authority.invalid-clock", "$.now", "now() must return a UTC timestamp")],
    };
  }
  if (timestampSchema.safeParse(probe).success) {
    return { now, issues: [] };
  }
  return {
    now,
    issues: [
      diagnostic(
        "authority.invalid-clock",
        "$.now",
        "now() must return a UTC ISO-8601 timestamp ending in Z",
      ),
    ],
  };
}

function idFactoryIssues(idFactory: ((prefix: string) => string) | null): readonly Diagnostic[] {
  if (idFactory === null || typeof idFactory === "function") {
    return [];
  }
  return [
    diagnostic("authority.invalid-id-factory", "$.idFactory", "idFactory must be a function"),
  ];
}

function undoDepthIssues(maxUndoDepth: number): readonly Diagnostic[] {
  if (Number.isSafeInteger(maxUndoDepth) && maxUndoDepth >= 1 && maxUndoDepth <= MAX_UNDO_DEPTH) {
    return [];
  }
  return [
    diagnostic(
      "authority.invalid-undo-depth",
      "$.maxUndoDepth",
      `maxUndoDepth must be an integer between 1 and ${String(MAX_UNDO_DEPTH)}`,
    ),
  ];
}

function resolveOptions(
  options: AuthorityOptions | undefined,
  authorityId: string,
): ValidationResult<ResolvedOptions> {
  const author = options?.author ?? "SlapGene Core";
  const clock = resolveClock(options);
  const idFactory = options?.idFactory ?? null;
  const maxUndoDepth = options?.maxUndoDepth ?? 1_000;
  const diagnostics: Diagnostic[] = [
    ...authorityIdIssues(authorityId),
    ...authorIssues(author),
    ...clock.issues,
    ...idFactoryIssues(idFactory),
    ...undoDepthIssues(maxUndoDepth),
  ];

  if (hasError(diagnostics)) {
    return { ok: false, diagnostics };
  }
  return {
    ok: true,
    value: {
      author,
      now: clock.now,
      idFactory,
      maxUndoDepth,
    },
  };
}

function generateId(
  authorityId: string,
  factory: ((prefix: string) => string) | null,
  sequence: number,
  prefix: string,
): StableId {
  const id =
    factory !== null ? factory(prefix) : `${authorityId}.${prefix}.${sequence.toString(36)}`;
  if (!stableIdSchema.safeParse(id).success) {
    throw new RangeError(
      `Generated ID ${JSON.stringify(id)} is not a stable ID (non-empty, no whitespace)`,
    );
  }
  return id;
}

function seedHistoryIssues(
  document: MoleculeDocument,
  history: HistoryGraph,
): readonly Diagnostic[] {
  const issues: Diagnostic[] = [...historyGraphIssues(history)];
  if (history.documentId !== document.documentId) {
    issues.push(
      diagnostic(
        "authority.seed-history-document",
        "$.history.documentId",
        "History must belong to the seeded document",
      ),
    );
  }
  const snapshot = currentSnapshotDocument(history);
  if (snapshot === null) {
    issues.push(
      diagnostic(
        "authority.seed-history-snapshot",
        "$.history.currentEventId",
        "The current history event must contain a complete snapshot document",
      ),
    );
  } else if (!deepEqualJson(snapshot, document)) {
    issues.push(
      diagnostic(
        "authority.seed-history-mismatch",
        "$.history.currentEventId",
        "The current history snapshot must equal the seeded document",
      ),
    );
  }
  return issues;
}

function appendCheckpointHistoryIssues(
  document: MoleculeDocument,
  history: HistoryGraph | null,
  path: string,
  issues: Diagnostic[],
): void {
  if (history === null) return;
  issues.push(...rebaseDiagnostics(historyGraphIssues(history), path));
  if (history.documentId !== document.documentId) {
    issues.push(
      diagnostic(
        "authority.checkpoint-history-document",
        `${path}.documentId`,
        "Checkpoint history must belong to its document",
      ),
    );
  }
  const snapshot = currentSnapshotDocument(history);
  if (snapshot === null) {
    issues.push(
      diagnostic(
        "authority.checkpoint-current-not-snapshot",
        `${path}.currentEventId`,
        "The current history event must contain a complete snapshot document",
      ),
    );
  } else if (!deepEqualJson(snapshot, document)) {
    issues.push(
      diagnostic(
        "authority.checkpoint-current-mismatch",
        `${path}.currentEventId`,
        "The current history snapshot must equal the checkpoint document",
      ),
    );
  }
}

function appendManagementStackIssues(
  document: MoleculeDocument,
  stack: readonly HistoryManagementEntry[],
  base: string,
  stackName: "managementUndo" | "managementRedo",
  issues: Diagnostic[],
): void {
  stack.forEach((item, index) => {
    const itemBase = `${base}.${stackName}[${String(index)}]`;
    if (item.revision !== document.revision) {
      issues.push(
        diagnostic(
          "authority.checkpoint-management-revision",
          `${itemBase}.revision`,
          "History-management entries must be bound to the checkpoint document revision",
        ),
      );
    }
    appendCheckpointHistoryIssues(document, item.history, `${itemBase}.history`, issues);
  });
}

function managedHistoryCandidate(
  document: MoleculeDocument,
  history: HistoryGraph | null,
): ValidationResult<HistoryGraph | null> {
  if (history === null) return { ok: true, value: null };
  const parsed = parseHistoryGraph(history);
  if (!parsed.ok) return parsed;
  const issues: Diagnostic[] = [];
  if (parsed.value.documentId !== document.documentId) {
    issues.push(
      diagnostic(
        "authority.history-document-mismatch",
        "$.history.documentId",
        "Managed History must belong to the document",
      ),
    );
  }
  const currentState = parsed.value.states.find(
    (state) => state.stateId === parsed.value.currentStateId,
  );
  const snapshot =
    currentState?.kind === "snapshot" && currentState.availability === "available"
      ? currentState.document
      : null;
  if (snapshot === null) {
    issues.push(
      diagnostic(
        "authority.history-snapshot-unavailable",
        "$.history.currentEventId",
        "Managed History must expose a complete current snapshot",
      ),
    );
  } else if (!deepEqualJson(snapshot, document)) {
    issues.push(
      diagnostic(
        "authority.history-snapshot-mismatch",
        "$.history.currentEventId",
        "Managed History snapshot must equal the document",
      ),
    );
  }
  if (hasError(issues)) return { ok: false, diagnostics: issues };
  return { ok: true, value: deepFreeze(parsed.value) };
}

function authorityCheckpointIssues(checkpoint: AuthorityCheckpoint): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  const documentIds = new Set<string>();
  checkpoint.documents.forEach((entry, index) => {
    const base = `$.documents[${String(index)}]`;
    issues.push(...rebaseDiagnostics(documentIssues(entry.document), `${base}.document`));
    appendCheckpointHistoryIssues(entry.document, entry.history, `${base}.history`, issues);
    if (documentIds.has(entry.document.documentId)) {
      issues.push(
        diagnostic(
          "authority.checkpoint-duplicate-document",
          `${base}.document.documentId`,
          `Duplicate document ID ${JSON.stringify(entry.document.documentId)}`,
        ),
      );
    }
    documentIds.add(entry.document.documentId);
    entry.undo.forEach((document, undoIndex) => {
      issues.push(
        ...rebaseDiagnostics(documentIssues(document), `${base}.undo[${String(undoIndex)}]`),
      );
      if (document.documentId !== entry.document.documentId) {
        issues.push(
          diagnostic(
            "authority.checkpoint-undo-document",
            `${base}.undo[${String(undoIndex)}].documentId`,
            "Undo snapshots must belong to the checkpoint document",
          ),
        );
      }
    });
    entry.redo.forEach((document, redoIndex) => {
      issues.push(
        ...rebaseDiagnostics(documentIssues(document), `${base}.redo[${String(redoIndex)}]`),
      );
      if (document.documentId !== entry.document.documentId) {
        issues.push(
          diagnostic(
            "authority.checkpoint-redo-document",
            `${base}.redo[${String(redoIndex)}].documentId`,
            "Redo snapshots must belong to the checkpoint document",
          ),
        );
      }
    });
    appendManagementStackIssues(
      entry.document,
      entry.managementUndo,
      base,
      "managementUndo",
      issues,
    );
    appendManagementStackIssues(
      entry.document,
      entry.managementRedo,
      base,
      "managementRedo",
      issues,
    );
  });

  const transactionIds = new Set<string>();
  checkpoint.appliedTransactionIds.forEach((transactionId, index) => {
    if (transactionIds.has(transactionId)) {
      issues.push(
        diagnostic(
          "authority.checkpoint-duplicate-transaction",
          `$.appliedTransactionIds[${String(index)}]`,
          `Duplicate applied transaction ID ${JSON.stringify(transactionId)}`,
        ),
      );
    }
    transactionIds.add(transactionId);
  });
  return issues;
}

function checkpointSchemaVersionIssue(input: unknown): Diagnostic | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  if (!Object.prototype.hasOwnProperty.call(input, "schemaVersion")) return null;
  const version = (input as Record<string, unknown>)["schemaVersion"];
  if (version === CHECKPOINT_SCHEMA_VERSION) return null;
  return diagnostic(
    "schema.unsupported-version",
    "$.schemaVersion",
    `Unsupported schema version ${JSON.stringify(version)}; this parser reads Authority checkpoint schema version ${String(CHECKPOINT_SCHEMA_VERSION)} only`,
  );
}

export function parseAuthorityCheckpoint(input: unknown): ValidationResult<AuthorityCheckpoint> {
  const versionIssue = checkpointSchemaVersionIssue(input);
  if (versionIssue !== null) {
    return { ok: false, diagnostics: [versionIssue] };
  }
  const resourceIssues = checkJsonResourceBounds(input).map((issue) =>
    diagnostic(issue.code, issue.path, issue.message),
  );
  if (resourceIssues.length > 0) {
    return { ok: false, diagnostics: resourceIssues };
  }
  const parsed = checkpointSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, diagnostics: fromZodError(parsed.error) };
  }
  const problems = authorityCheckpointIssues(parsed.data);
  if (hasError(problems)) {
    return { ok: false, diagnostics: problems };
  }
  return { ok: true, value: parsed.data };
}

export function validateAuthorityCheckpoint(input: unknown): readonly Diagnostic[] {
  const parsed = parseAuthorityCheckpoint(input);
  return parsed.ok ? [] : parsed.diagnostics;
}

function envelopeIds(input: unknown): EnvelopeIds | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return null;
  }
  const record = input as Record<string, unknown>;
  const commandId = record["commandId"];
  const transactionId = record["transactionId"];
  const documentId = record["documentId"];
  if (
    typeof commandId !== "string" ||
    typeof transactionId !== "string" ||
    typeof documentId !== "string"
  ) {
    return null;
  }
  if (
    !stableIdSchema.safeParse(commandId).success ||
    !stableIdSchema.safeParse(transactionId).success ||
    !stableIdSchema.safeParse(documentId).success
  ) {
    return null;
  }
  return { commandId, transactionId, documentId };
}

function limitRejectionDiagnostics(diagnostics: readonly Diagnostic[]): readonly Diagnostic[] {
  const capped = diagnostics.slice(0, 10_000);
  if (capped.some((entry) => entry.severity === "error")) {
    return capped;
  }
  return [
    ...capped.slice(0, 9_999),
    diagnostic("authority.rejected", "$", "The transaction was rejected"),
  ];
}

function limitAcceptedDiagnostics(diagnostics: readonly Diagnostic[]): readonly Diagnostic[] {
  return diagnostics.filter((entry) => entry.severity === "warning").slice(0, 10_000);
}

function toJsonObject(value: unknown): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

type MutationLabelHandlers = {
  readonly [K in MutationOperation["kind"]]: (
    operation: Extract<MutationOperation, { kind: K }>,
  ) => string;
};

/** One label per mutation kind; the map is total over the discriminant. */
const MUTATION_LABELS: MutationLabelHandlers = {
  insert: (operation) =>
    `Insert ${String(operation.residues.length)} bp at ${String(operation.at.start)}`,
  delete: (operation) =>
    `Delete ${String(spanLength(operation.span))} bp at ${String(operation.span.start)}`,
  replace: (operation) =>
    `Replace ${String(spanLength(operation.span))} bp with ${String(operation.residues.length)} bp at ${String(operation.span.start)}`,
  "reverse-complement": (operation) =>
    operation.target.kind === "whole"
      ? "Reverse complement whole molecule"
      : `Reverse complement ${String(operation.target.span.start)}-${String(operation.target.span.end)}`,
  "add-feature": (operation) => `Add feature ${operation.feature.name || operation.feature.id}`,
  "update-feature": (operation) =>
    `Update feature ${operation.feature.name || operation.featureId}`,
  "remove-feature": (operation) => `Remove feature ${operation.featureId}`,
  "add-primer": (operation) => `Add primer ${operation.primer.name || operation.primer.id}`,
  "update-primer": (operation) => `Update primer ${operation.primer.name || operation.primerId}`,
  "remove-primer": (operation) => `Remove primer ${operation.primerId}`,
  "add-translation": (operation) => `Add translation ${operation.translation.id}`,
  "update-translation": (operation) => `Update translation ${operation.translationId}`,
  "remove-translation": (operation) => `Remove translation ${operation.translationId}`,
  "set-topology": (operation) => `Set topology ${operation.topology}`,
  "set-methylation": () => "Set methylation flags",
  "set-document-properties": () => "Set document properties",
  compound: (operation) => `Compound edit (${String(operation.edits.length)} operations)`,
};

function mutationLabel(operation: MutationOperation): string {
  // Reason: MUTATION_LABELS is total over `MutationOperation["kind"]`, so the
  // indexed label always accepts this operation; the widening only satisfies
  // the compiler.
  const label = MUTATION_LABELS[operation.kind] as (operation: MutationOperation) => string;
  return label(operation).slice(0, 1_024);
}

function unsupportedMutationIssues(
  operation: MutationOperation,
  path: string,
): readonly Diagnostic[] {
  if (operation.kind === "set-topology") {
    if (operation.topology === "circular" && operation.origin !== null && operation.origin !== 0) {
      return [
        diagnostic(
          "authority.origin-unsupported",
          `${path}.origin`,
          "Nonzero circular origin requires origin-rotation semantics that are not specified; only origin 0 is supported",
        ),
      ];
    }
    return [];
  }
  if (operation.kind === "compound") {
    return operation.edits.flatMap((edit, index) =>
      unsupportedMutationIssues(edit, `${path}.edits[${String(index)}]`),
    );
  }
  return [];
}

function withSequenceOutcome(
  document: MoleculeDocument,
  outcome: SequenceEditOutcome,
): MoleculeDocument {
  return {
    ...document,
    residues: outcome.residues,
    features: outcome.features,
    translations: outcome.translations,
    editMarkers: outcome.editMarkers,
  };
}

interface MutationOutcome {
  readonly document: MoleculeDocument;
  readonly diagnostics: readonly Diagnostic[];
}

interface CommitContext {
  readonly commandId: string;
  readonly transactionId: string;
  readonly baseRevision: number;
  readonly label: string;
  readonly parameters: JsonObject;
  readonly operation?: MutationOperation;
  readonly diagnostics: readonly Diagnostic[];
}

type HistoryBuild =
  | { readonly ok: true; readonly history: HistoryGraph }
  | { readonly ok: false; readonly result: TransactionResult };

function commandEnvelope(command: DocumentCommand): EnvelopeIds {
  return {
    commandId: command.commandId,
    transactionId: command.transactionId,
    documentId: command.documentId,
  };
}

function missingHistoryFailure(action: string): ValidationResult<HistoryGraph | null> {
  return {
    ok: false,
    diagnostics: [
      diagnostic("authority.history-unavailable", "$.history", `There is no History to ${action}`),
    ],
  };
}

function historyRetentionFailure(
  result: HistoryRetentionFailure,
): ValidationResult<HistoryGraph | null> {
  return { ok: false, diagnostics: result.diagnostics };
}

function rejectedResult(
  reason: TransactionRejectionReason,
  ids: EnvelopeIds,
  diagnostics: readonly Diagnostic[],
  currentDocument: MoleculeDocument | null,
): TransactionResult {
  const currentRevision = currentDocument === null ? null : currentDocument.revision;
  const result: RejectedTransaction = {
    status: "rejected",
    schemaVersion: 1,
    commandId: ids.commandId,
    transactionId: ids.transactionId,
    documentId: ids.documentId,
    reason,
    diagnostics: limitRejectionDiagnostics(diagnostics),
    currentRevision,
    currentDocument,
  };
  return result;
}

export class DocumentAuthority {
  readonly authorityId: string;

  private readonly documents: Map<string, DocumentEntry>;
  private readonly appliedTransactionIds: Set<string>;
  private readonly author: string;
  private readonly now: () => Timestamp;
  private readonly customIdFactory: ((prefix: string) => string) | null;
  private readonly maxUndoDepth: number;
  private sequence: number;

  private constructor(
    authorityId: string,
    sequence: number,
    documents: Map<string, DocumentEntry>,
    appliedTransactionIds: Set<string>,
    options: ResolvedOptions,
  ) {
    this.authorityId = authorityId;
    this.sequence = sequence;
    this.documents = documents;
    this.appliedTransactionIds = appliedTransactionIds;
    this.author = options.author;
    this.now = options.now;
    this.customIdFactory = options.idFactory;
    this.maxUndoDepth = options.maxUndoDepth;
  }

  private nextId(prefix: string): StableId {
    this.sequence += 1;
    return generateId(this.authorityId, this.customIdFactory, this.sequence, prefix);
  }

  private clock(): HistoryClock {
    return {
      now: this.now,
      nextId: (prefix) => this.nextId(prefix),
      author: this.author,
    };
  }

  static create(
    seeds: readonly AuthoritySeed[],
    options: AuthorityOptions = {},
  ): ValidationResult<DocumentAuthority> {
    const authorityId = options.authorityId ?? defaultAuthorityId();
    const resolved = resolveOptions(options, authorityId);
    if (!resolved.ok) {
      return resolved;
    }
    if (seeds.length > MAX_CHECKPOINT_DOCUMENTS) {
      return {
        ok: false,
        diagnostics: [
          diagnostic(
            "authority.too-many-documents",
            "$.documents",
            `At most ${String(MAX_CHECKPOINT_DOCUMENTS)} documents are supported`,
          ),
        ],
      };
    }

    let sequence = 0;
    const clock: HistoryClock = {
      now: resolved.value.now,
      nextId: (prefix) => {
        sequence += 1;
        return generateId(authorityId, resolved.value.idFactory, sequence, prefix);
      },
      author: resolved.value.author,
    };

    const diagnostics: Diagnostic[] = [];
    const documents = new Map<string, DocumentEntry>();
    const seen = new Set<string>();
    seeds.forEach((seed, index) => {
      const parsed = parseMoleculeDocument(seed.document);
      if (!parsed.ok) {
        diagnostics.push(
          ...rebaseDiagnostics(parsed.diagnostics, `$.seeds[${String(index)}].document`),
        );
        return;
      }
      const document = parsed.value;
      if (seen.has(document.documentId)) {
        diagnostics.push(
          diagnostic(
            "authority.duplicate-document",
            `$.seeds[${String(index)}].document.documentId`,
            `Duplicate document ID ${JSON.stringify(document.documentId)}`,
          ),
        );
        return;
      }
      seen.add(document.documentId);
      let history: HistoryGraph | null;
      if (seed.history === null) {
        history = null;
      } else if (seed.history !== undefined) {
        const parsedHistory = parseHistoryGraph(seed.history);
        if (!parsedHistory.ok) {
          diagnostics.push(
            ...rebaseDiagnostics(parsedHistory.diagnostics, `$.seeds[${String(index)}].history`),
          );
          return;
        }
        const historyIssues = seedHistoryIssues(document, parsedHistory.value);
        if (hasError(historyIssues)) {
          diagnostics.push(
            ...rebaseDiagnostics(historyIssues, `$.seeds[${String(index)}].history`),
          );
          return;
        }
        history = parsedHistory.value;
      } else {
        const parsedRoot = parseHistoryGraph(createRootHistory(document, clock));
        if (!parsedRoot.ok) {
          diagnostics.push(
            ...rebaseDiagnostics(parsedRoot.diagnostics, `$.seeds[${String(index)}].history`),
          );
          return;
        }
        history = parsedRoot.value;
      }
      documents.set(document.documentId, {
        document: deepFreeze(document),
        history: deepFreeze(history),
        undo: [],
        redo: [],
        managementUndo: [],
        managementRedo: [],
        selections: new Map<string, SelectionState>(),
      });
    });

    if (hasError(diagnostics)) {
      return { ok: false, diagnostics };
    }
    return {
      ok: true,
      value: new DocumentAuthority(
        authorityId,
        sequence,
        documents,
        new Set<string>(),
        resolved.value,
      ),
    };
  }

  static restoreFromCheckpoint(
    input: unknown,
    options: AuthorityOptions = {},
  ): ValidationResult<DocumentAuthority> {
    const parsed = parseAuthorityCheckpoint(input);
    if (!parsed.ok) {
      return parsed;
    }
    return DocumentAuthority.buildFromValidatedCheckpoint(parsed.value, options);
  }

  private static buildFromValidatedCheckpoint(
    checkpoint: AuthorityCheckpoint,
    options: AuthorityOptions,
  ): ValidationResult<DocumentAuthority> {
    const resolved = resolveOptions(options, checkpoint.authorityId);
    if (!resolved.ok) {
      return resolved;
    }
    const documents = new Map<string, DocumentEntry>();
    checkpoint.documents.forEach((entry) => {
      documents.set(entry.document.documentId, {
        document: deepFreeze(entry.document),
        history: deepFreeze(entry.history),
        undo: entry.undo.map((document) => ({ document: deepFreeze(document) })),
        redo: entry.redo.map((document) => ({ document: deepFreeze(document) })),
        managementUndo: entry.managementUndo.map((item) => ({
          history: deepFreeze(item.history),
          revision: item.revision,
        })),
        managementRedo: entry.managementRedo.map((item) => ({
          history: deepFreeze(item.history),
          revision: item.revision,
        })),
        selections: new Map<string, SelectionState>(),
      });
    });
    return {
      ok: true,
      value: new DocumentAuthority(
        checkpoint.authorityId,
        checkpoint.sequence,
        documents,
        new Set(checkpoint.appliedTransactionIds),
        resolved.value,
      ),
    };
  }

  /**
   * Add one document to an existing authority without rebuilding it.
   *
   * Registration is atomic: the document, its History and the duplicate check
   * are fully validated before any map changes, so a refused registration
   * leaves documents, revisions, undo/redo stacks and selections untouched.
   * Generated ids continue the authority's own sequence, keeping every id
   * unique, and the authority id, clock, author and checkpoint cap are
   * preserved.
   */
  registerDocument(seed: AuthoritySeed): ValidationResult<{ documentId: string }> {
    if (this.documents.size >= MAX_CHECKPOINT_DOCUMENTS) {
      return {
        ok: false,
        diagnostics: [
          diagnostic(
            "authority.too-many-documents",
            "$.documents",
            `At most ${String(MAX_CHECKPOINT_DOCUMENTS)} documents are supported`,
          ),
        ],
      };
    }
    const parsed = parseMoleculeDocument(seed.document);
    if (!parsed.ok) {
      return { ok: false, diagnostics: rebaseDiagnostics(parsed.diagnostics, "$.document") };
    }
    const document = parsed.value;
    if (this.documents.has(document.documentId)) {
      return {
        ok: false,
        diagnostics: [
          diagnostic(
            "authority.duplicate-document",
            "$.document.documentId",
            `Duplicate document ID ${JSON.stringify(document.documentId)}`,
          ),
        ],
      };
    }
    let history: HistoryGraph | null;
    if (seed.history === null) {
      history = null;
    } else if (seed.history !== undefined) {
      const parsedHistory = parseHistoryGraph(seed.history);
      if (!parsedHistory.ok) {
        return {
          ok: false,
          diagnostics: rebaseDiagnostics(parsedHistory.diagnostics, "$.history"),
        };
      }
      const issues = seedHistoryIssues(document, parsedHistory.value);
      if (hasError(issues)) {
        return { ok: false, diagnostics: rebaseDiagnostics(issues, "$.history") };
      }
      history = parsedHistory.value;
    } else {
      const parsedRoot = parseHistoryGraph(createRootHistory(document, this.clock()));
      if (!parsedRoot.ok) {
        return {
          ok: false,
          diagnostics: rebaseDiagnostics(parsedRoot.diagnostics, "$.history"),
        };
      }
      history = parsedRoot.value;
    }
    this.documents.set(document.documentId, {
      document: deepFreeze(document),
      history: deepFreeze(history),
      undo: [],
      redo: [],
      managementUndo: [],
      managementRedo: [],
      selections: new Map<string, SelectionState>(),
    });
    return { ok: true, value: { documentId: document.documentId } };
  }

  /**
   * Drop one document and its entire entry: History, undo/redo stacks and
   * selections go with it. No other document changes. Returns `false` when
   * this authority does not manage the id.
   */
  removeDocument(documentId: string): boolean {
    return this.documents.delete(documentId);
  }

  listDocumentIds(): readonly string[] {
    return [...this.documents.keys()];
  }

  getDocument(documentId: string): MoleculeDocument | null {
    return this.documents.get(documentId)?.document ?? null;
  }

  getHistory(documentId: string): HistoryGraph | null {
    return this.documents.get(documentId)?.history ?? null;
  }

  getSelection(documentId: string, surfaceId: string): SelectionState {
    const state = this.documents.get(documentId)?.selections.get(surfaceId);
    if (state !== undefined) {
      return state;
    }
    return deepFreeze({
      documentId,
      surfaceId,
      spans: [],
      caret: null,
    });
  }

  canUndo(documentId: string): boolean {
    return (this.documents.get(documentId)?.undo.length ?? 0) > 0;
  }

  canRedo(documentId: string): boolean {
    return (this.documents.get(documentId)?.redo.length ?? 0) > 0;
  }

  canUndoHistoryManagement(documentId: string): boolean {
    return (this.documents.get(documentId)?.managementUndo.length ?? 0) > 0;
  }

  canRedoHistoryManagement(documentId: string): boolean {
    return (this.documents.get(documentId)?.managementRedo.length ?? 0) > 0;
  }

  execute(input: unknown): TransactionResult {
    const parsed = parseDocumentCommand(input);
    if (!parsed.ok) {
      const ids = envelopeIds(input);
      if (ids === null) {
        throw new TypeError(
          "execute requires a command envelope with valid commandId, transactionId and documentId",
        );
      }
      return rejectedResult("invalid", ids, parsed.diagnostics, null);
    }
    const command = parsed.value;
    const envelope = commandEnvelope(command);

    const replayed = this.replayedResult(command, envelope);
    if (replayed !== null) {
      return replayed;
    }

    const entry = this.documents.get(command.documentId);
    if (entry === undefined) {
      return rejectedResult(
        "forbidden",
        envelope,
        [
          diagnostic(
            "authority.unknown-document",
            "$.documentId",
            `Document ${JSON.stringify(command.documentId)} is not managed by this authority`,
          ),
        ],
        null,
      );
    }

    if (command.baseRevision !== entry.document.revision) {
      return rejectedResult(
        "stale",
        envelope,
        [
          diagnostic(
            "authority.stale",
            "$.baseRevision",
            `Command base revision ${String(command.baseRevision)} is stale; current revision is ${String(entry.document.revision)}`,
          ),
        ],
        entry.document,
      );
    }

    const commandIssues = commandAgainstDocumentIssues(command, entry.document);
    if (hasError(commandIssues)) {
      return rejectedResult("invalid", envelope, commandIssues, null);
    }

    if (command.scope === "mutation") {
      return this.executeMutation(command, entry, envelope);
    }
    return this.acceptNonMutation(command, entry);
  }

  private replayedResult(
    command: DocumentCommand,
    envelope: EnvelopeIds,
  ): TransactionResult | null {
    if (!this.appliedTransactionIds.has(command.transactionId)) {
      return null;
    }
    return rejectedResult(
      "forbidden",
      envelope,
      [
        diagnostic(
          "authority.replayed-transaction",
          "$.transactionId",
          `Transaction ${JSON.stringify(command.transactionId)} has already been committed`,
        ),
      ],
      this.documents.get(command.documentId)?.document ?? null,
    );
  }

  private executeMutation(
    command: DocumentCommand,
    entry: DocumentEntry,
    envelope: EnvelopeIds,
  ): TransactionResult {
    const operation = command.operation as MutationOperation;
    const unsupported = unsupportedMutationIssues(operation, "$.operation");
    if (unsupported.length > 0) {
      return rejectedResult("forbidden", envelope, unsupported, null);
    }
    const outcome = this.applyMutation(entry.document, operation);
    if (hasError(outcome.diagnostics)) {
      return rejectedResult("invalid", envelope, outcome.diagnostics, null);
    }
    const previous = entry.document;
    const result = this.commit(entry, outcome.document, {
      commandId: command.commandId,
      transactionId: command.transactionId,
      baseRevision: previous.revision,
      label: mutationLabel(operation),
      parameters: { operation: toJsonObject(operation) },
      operation,
      diagnostics: outcome.diagnostics,
    });
    if (result.status === "accepted") {
      this.pushUndo(entry, previous);
      entry.redo = [];
      entry.managementUndo = [];
      entry.managementRedo = [];
    }
    return result;
  }

  private acceptNonMutation(command: DocumentCommand, entry: DocumentEntry): TransactionResult {
    const accepted = this.acceptedNonMutation(command, entry.document);
    if (accepted.status === "accepted" && command.scope === "selection") {
      this.applySelection(entry, command.operation, command.surfaceId);
    }
    return accepted;
  }

  undo(documentId: string): TransactionResult {
    if (!stableIdSchema.safeParse(documentId).success) {
      throw new TypeError("undo requires a valid documentId");
    }
    const ids: EnvelopeIds = {
      commandId: this.nextId("command"),
      transactionId: this.nextId("transaction"),
      documentId,
    };
    const entry = this.documents.get(documentId);
    if (entry === undefined) {
      return rejectedResult(
        "forbidden",
        ids,
        [
          diagnostic(
            "authority.unknown-document",
            "$.documentId",
            `Document ${JSON.stringify(documentId)} is not managed by this authority`,
          ),
        ],
        null,
      );
    }
    const target = entry.undo[entry.undo.length - 1];
    if (target === undefined) {
      return rejectedResult(
        "forbidden",
        ids,
        [diagnostic("authority.undo-empty", "$.documentId", "There is no committed state to undo")],
        entry.document,
      );
    }
    const previous = entry.document;
    const result = this.commit(entry, target.document, {
      commandId: ids.commandId,
      transactionId: ids.transactionId,
      baseRevision: previous.revision,
      label: "Undo",
      parameters: { action: "undo" },
      diagnostics: [],
    });
    if (result.status === "accepted") {
      entry.undo.pop();
      this.pushRedo(entry, previous);
      entry.managementUndo = [];
      entry.managementRedo = [];
    }
    return result;
  }

  redo(documentId: string): TransactionResult {
    if (!stableIdSchema.safeParse(documentId).success) {
      throw new TypeError("redo requires a valid documentId");
    }
    const ids: EnvelopeIds = {
      commandId: this.nextId("command"),
      transactionId: this.nextId("transaction"),
      documentId,
    };
    const entry = this.documents.get(documentId);
    if (entry === undefined) {
      return rejectedResult(
        "forbidden",
        ids,
        [
          diagnostic(
            "authority.unknown-document",
            "$.documentId",
            `Document ${JSON.stringify(documentId)} is not managed by this authority`,
          ),
        ],
        null,
      );
    }
    const target = entry.redo[entry.redo.length - 1];
    if (target === undefined) {
      return rejectedResult(
        "forbidden",
        ids,
        [diagnostic("authority.redo-empty", "$.documentId", "There is no undone state to redo")],
        entry.document,
      );
    }
    const previous = entry.document;
    const result = this.commit(entry, target.document, {
      commandId: ids.commandId,
      transactionId: ids.transactionId,
      baseRevision: previous.revision,
      label: "Redo",
      parameters: { action: "redo" },
      diagnostics: [],
    });
    if (result.status === "accepted") {
      entry.redo.pop();
      this.pushUndo(entry, previous);
      entry.managementUndo = [];
      entry.managementRedo = [];
    }
    return result;
  }

  /**
   * Trim retained ancestry to `ancestorLevels` without changing the current
   * snapshot, biological revision or molecular undo/redo. A successful change
   * is recorded on the separate History-management undo stack.
   */
  trimHistoryByDepth(
    documentId: string,
    ancestorLevels: number,
  ): ValidationResult<HistoryGraph | null> {
    const found = this.historyManagementEntry(documentId, "trimHistoryByDepth");
    if (!found.ok) return found;
    const entry = found.entry;
    if (entry.history === null) return missingHistoryFailure("trim");
    const result: HistoryRetentionResult = trimHistoryGraphByDepth(entry.history, ancestorLevels);
    if (!result.ok) return historyRetentionFailure(result);
    return this.acceptRetainedHistory(entry, result);
  }

  /**
   * Erase one event and its exclusive ancestors without changing the current
   * snapshot, biological revision or molecular undo/redo.
   */
  eraseHistoryEventAndAncestors(
    documentId: string,
    eventId: string,
  ): ValidationResult<HistoryGraph | null> {
    const found = this.historyManagementEntry(documentId, "eraseHistoryEventAndAncestors");
    if (!found.ok) return found;
    const entry = found.entry;
    if (entry.history === null) return missingHistoryFailure("erase an event from");
    const result: HistoryRetentionResult = eraseHistoryGraphEventAndAncestors(
      entry.history,
      eventId,
    );
    if (!result.ok) return historyRetentionFailure(result);
    return this.acceptRetainedHistory(entry, result);
  }

  /**
   * Replace the whole History graph with `null`, keeping the document,
   * revision and molecular undo/redo unchanged.
   */
  eraseHistory(documentId: string): ValidationResult<HistoryGraph | null> {
    const found = this.historyManagementEntry(documentId, "eraseHistory");
    if (!found.ok) return found;
    const entry = found.entry;
    if (entry.history === null) return missingHistoryFailure("erase");
    return this.commitManagedHistory(entry, null);
  }

  /**
   * Restore the History graph recorded by the last accepted management
   * operation. Each entry stays bound to the biological revision where it was
   * captured; biological commits clear the management stacks.
   */
  undoHistoryManagement(documentId: string): ValidationResult<HistoryGraph | null> {
    const found = this.historyManagementEntry(documentId, "undoHistoryManagement");
    if (!found.ok) return found;
    return this.shiftManagedHistory(
      found.entry,
      "managementUndo",
      "managementRedo",
      "authority.history-management-undo-empty",
      "There is no History-management action to undo",
    );
  }

  redoHistoryManagement(documentId: string): ValidationResult<HistoryGraph | null> {
    const found = this.historyManagementEntry(documentId, "redoHistoryManagement");
    if (!found.ok) return found;
    return this.shiftManagedHistory(
      found.entry,
      "managementRedo",
      "managementUndo",
      "authority.history-management-redo-empty",
      "There is no undone History-management action to redo",
    );
  }

  toCheckpoint(): AuthorityCheckpoint {
    const checkpoint: AuthorityCheckpoint = {
      schemaVersion: CHECKPOINT_SCHEMA_VERSION,
      authorityId: this.authorityId,
      sequence: this.sequence,
      documents: [...this.documents.values()].map((entry) => ({
        document: entry.document,
        history: entry.history,
        undo: entry.undo.map((item) => item.document),
        redo: entry.redo.map((item) => item.document),
        managementUndo: entry.managementUndo.map((item) => ({
          history: item.history,
          revision: item.revision,
        })),
        managementRedo: entry.managementRedo.map((item) => ({
          history: item.history,
          revision: item.revision,
        })),
      })),
      appliedTransactionIds: [...this.appliedTransactionIds],
    };
    return deepFreeze(checkpoint);
  }

  private pushUndo(entry: DocumentEntry, document: MoleculeDocument): void {
    entry.undo.push({ document });
    while (entry.undo.length > this.maxUndoDepth) {
      entry.undo.shift();
    }
  }

  private pushRedo(entry: DocumentEntry, document: MoleculeDocument): void {
    entry.redo.push({ document });
    while (entry.redo.length > this.maxUndoDepth) {
      entry.redo.shift();
    }
  }

  private historyManagementEntry(
    documentId: string,
    operation: string,
  ):
    | { readonly ok: true; readonly entry: DocumentEntry }
    | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] } {
    if (!stableIdSchema.safeParse(documentId).success) {
      throw new TypeError(`${operation} requires a valid documentId`);
    }
    const entry = this.documents.get(documentId);
    if (entry === undefined) {
      return {
        ok: false,
        diagnostics: [
          diagnostic(
            "authority.unknown-document",
            "$.documentId",
            `Document ${JSON.stringify(documentId)} is not managed by this authority`,
          ),
        ],
      };
    }
    return { ok: true, entry };
  }

  private acceptRetainedHistory(
    entry: DocumentEntry,
    result: HistoryRetentionSuccess,
  ): ValidationResult<HistoryGraph | null> {
    return this.commitManagedHistory(entry, result.graph);
  }

  private commitManagedHistory(
    entry: DocumentEntry,
    candidate: HistoryGraph | null,
  ): ValidationResult<HistoryGraph | null> {
    const validated = managedHistoryCandidate(entry.document, candidate);
    if (!validated.ok) return validated;
    const previous = entry.history;
    entry.managementUndo.push({ history: previous, revision: entry.document.revision });
    while (entry.managementUndo.length > this.maxUndoDepth) {
      entry.managementUndo.shift();
    }
    entry.managementRedo = [];
    entry.history = validated.value;
    return { ok: true, value: validated.value };
  }

  private shiftManagedHistory(
    entry: DocumentEntry,
    sourceKey: "managementUndo" | "managementRedo",
    destinationKey: "managementUndo" | "managementRedo",
    emptyCode: string,
    emptyMessage: string,
  ): ValidationResult<HistoryGraph | null> {
    const source = entry[sourceKey];
    const target = source[source.length - 1];
    if (target === undefined) {
      return {
        ok: false,
        diagnostics: [diagnostic(emptyCode, "$.documentId", emptyMessage)],
      };
    }
    if (target.revision !== entry.document.revision) {
      return {
        ok: false,
        diagnostics: [
          diagnostic(
            "authority.history-management-stale",
            "$.revision",
            `History-management entry was captured at revision ${String(target.revision)} but the document is at revision ${String(entry.document.revision)}`,
          ),
        ],
      };
    }
    const validated = managedHistoryCandidate(entry.document, target.history);
    if (!validated.ok) return validated;
    source.pop();
    const destination = entry[destinationKey];
    destination.push({ history: entry.history, revision: entry.document.revision });
    while (destination.length > this.maxUndoDepth) {
      destination.shift();
    }
    entry.history = validated.value;
    return { ok: true, value: validated.value };
  }

  private commitGuard(
    entry: DocumentEntry,
    ids: EnvelopeIds,
    context: CommitContext,
  ): TransactionResult | null {
    if (
      !this.appliedTransactionIds.has(context.transactionId) &&
      this.appliedTransactionIds.size >= MAX_REPLAY_IDS
    ) {
      return rejectedResult(
        "forbidden",
        ids,
        [
          diagnostic(
            "authority.replay-cache-full",
            "$.transactionId",
            "The replay-protection cache is full",
          ),
        ],
        entry.document,
      );
    }
    if (entry.history !== null && entry.history.events.length >= MAX_HISTORY_EVENTS) {
      return rejectedResult(
        "forbidden",
        ids,
        [
          diagnostic(
            "authority.history-limit",
            "$.history",
            `The history graph is limited to ${String(MAX_HISTORY_EVENTS)} events`,
          ),
        ],
        entry.document,
      );
    }
    if (context.baseRevision !== entry.document.revision) {
      return rejectedResult(
        "stale",
        ids,
        [
          diagnostic(
            "authority.stale",
            "$.baseRevision",
            `Commit base revision ${String(context.baseRevision)} does not match current revision ${String(entry.document.revision)}`,
          ),
        ],
        entry.document,
      );
    }
    if (entry.document.revision >= Number.MAX_SAFE_INTEGER) {
      return rejectedResult(
        "forbidden",
        ids,
        [
          diagnostic(
            "authority.revision-exhausted",
            "$.revision",
            "The biological revision counter is exhausted",
          ),
        ],
        entry.document,
      );
    }
    return null;
  }

  private buildNextHistory(
    entry: DocumentEntry,
    nextDocument: MoleculeDocument,
    context: CommitContext,
    ids: EnvelopeIds,
  ): HistoryBuild {
    let nextHistory: HistoryGraph;
    try {
      const base = entry.history ?? createRootHistory(entry.document, this.clock());
      nextHistory = appendSnapshotEvent(base, {
        inputDocument: entry.document,
        outputDocument: nextDocument,
        label: context.label,
        parameters: context.parameters,
        clock: this.clock(),
        ...(context.operation === undefined ? {} : { operation: context.operation }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        result: rejectedResult(
          "forbidden",
          ids,
          [diagnostic("authority.history-commit", "$.history", message)],
          entry.document,
        ),
      };
    }
    const parsedHistory = parseHistoryGraph(nextHistory);
    if (!parsedHistory.ok) {
      return { ok: false, result: rejectedResult("invalid", ids, parsedHistory.diagnostics, null) };
    }
    return { ok: true, history: deepFreeze(parsedHistory.value) };
  }

  private commit(
    entry: DocumentEntry,
    candidate: MoleculeDocument,
    context: CommitContext,
  ): TransactionResult {
    const ids: EnvelopeIds = {
      commandId: context.commandId,
      transactionId: context.transactionId,
      documentId: entry.document.documentId,
    };
    const guard = this.commitGuard(entry, ids, context);
    if (guard !== null) {
      return guard;
    }

    const candidateDocument: MoleculeDocument = {
      ...candidate,
      schemaVersion: 1,
      documentId: entry.document.documentId,
      revision: entry.document.revision + 1,
    };
    const parsed = parseMoleculeDocument(candidateDocument);
    if (!parsed.ok) {
      return rejectedResult("invalid", ids, parsed.diagnostics, null);
    }
    const nextDocument = deepFreeze(parsed.value);

    const history = this.buildNextHistory(entry, nextDocument, context, ids);
    if (!history.ok) {
      return history.result;
    }

    const accepted: AcceptedTransaction = {
      status: "accepted",
      schemaVersion: 1,
      commandId: context.commandId,
      transactionId: context.transactionId,
      documentId: nextDocument.documentId,
      scope: "mutation",
      baseRevision: context.baseRevision,
      revision: nextDocument.revision,
      document: nextDocument,
      historyEventId: history.history.currentEventId,
      provenanceRefs: [],
      diagnostics: limitAcceptedDiagnostics(context.diagnostics),
    };
    const resultIssues = transactionResultIssues(accepted);
    if (resultIssues.length > 0) {
      return rejectedResult("invalid", ids, resultIssues, null);
    }

    entry.document = nextDocument;
    entry.history = history.history;
    this.appliedTransactionIds.add(context.transactionId);
    return accepted;
  }

  private acceptedNonMutation(
    command: DocumentCommand,
    document: MoleculeDocument,
  ): TransactionResult {
    const accepted: AcceptedTransaction = {
      status: "accepted",
      schemaVersion: 1,
      commandId: command.commandId,
      transactionId: command.transactionId,
      documentId: document.documentId,
      scope: command.scope,
      baseRevision: command.baseRevision,
      revision: document.revision,
      document,
      historyEventId: null,
      provenanceRefs: [],
      diagnostics: [],
    };
    const issues = transactionResultIssues(accepted);
    if (issues.length > 0) {
      return rejectedResult(
        "invalid",
        {
          commandId: command.commandId,
          transactionId: command.transactionId,
          documentId: command.documentId,
        },
        issues,
        null,
      );
    }
    return accepted;
  }

  private applySelection(
    entry: DocumentEntry,
    operation: DocumentOperation,
    surfaceId: string,
  ): void {
    if (operation.kind === "set-selection") {
      entry.selections.set(
        surfaceId,
        deepFreeze({
          documentId: entry.document.documentId,
          surfaceId,
          spans: [...operation.spans],
          caret: null,
        }),
      );
    } else if (operation.kind === "clear-selection") {
      entry.selections.set(
        surfaceId,
        deepFreeze({
          documentId: entry.document.documentId,
          surfaceId,
          spans: [],
          caret: null,
        }),
      );
    } else if (operation.kind === "set-caret") {
      entry.selections.set(
        surfaceId,
        deepFreeze({
          documentId: entry.document.documentId,
          surfaceId,
          spans: [],
          caret: operation.position,
        }),
      );
    }
  }

  private applyMutation(document: MoleculeDocument, operation: MutationOperation): MutationOutcome {
    return applyMutationToDocument(document, operation);
  }
}

function sequenceOutcome(
  document: MoleculeDocument,
  outcome: SequenceEditOutcome,
): MutationOutcome {
  return {
    document: withSequenceOutcome(document, outcome),
    diagnostics: [...outcome.diagnostics],
  };
}

function mutationIssueOutcome(
  document: MoleculeDocument,
  code: string,
  path: string,
  message: string,
): MutationOutcome {
  return { document, diagnostics: [diagnostic(code, path, message)] };
}

function insertEdit(document: MoleculeDocument, operation: InsertOperation): MutationOutcome {
  return sequenceOutcome(document, editInsert(document, operation.at, operation.residues));
}

function deleteEdit(document: MoleculeDocument, operation: DeleteOperation): MutationOutcome {
  return sequenceOutcome(document, editDelete(document, operation.span));
}

function replaceEdit(document: MoleculeDocument, operation: ReplaceOperation): MutationOutcome {
  return sequenceOutcome(document, editReplace(document, operation.span, operation.residues));
}

function reverseComplementEdit(
  document: MoleculeDocument,
  operation: ReverseComplementOperation,
): MutationOutcome {
  return sequenceOutcome(document, editReverseComplement(document, operation.target));
}

function addFeatureEdit(
  document: MoleculeDocument,
  operation: AddFeatureOperation,
): MutationOutcome {
  if (document.features.some((feature) => feature.id === operation.feature.id)) {
    return mutationIssueOutcome(
      document,
      "authority.feature-exists",
      "$.operation.feature.id",
      "Feature ID already exists",
    );
  }
  return {
    document: { ...document, features: [...document.features, operation.feature] },
    diagnostics: [],
  };
}

function updateFeatureEdit(
  document: MoleculeDocument,
  operation: UpdateFeatureOperation,
): MutationOutcome {
  const index = document.features.findIndex((feature) => feature.id === operation.featureId);
  if (index < 0) {
    return mutationIssueOutcome(
      document,
      "authority.feature-not-found",
      "$.operation.featureId",
      "Feature ID does not exist",
    );
  }
  const features = [...document.features];
  features[index] = operation.feature;
  return { document: { ...document, features }, diagnostics: [] };
}

function removeFeatureEdit(
  document: MoleculeDocument,
  operation: RemoveFeatureOperation,
): MutationOutcome {
  const features = document.features.filter((feature) => feature.id !== operation.featureId);
  if (features.length === document.features.length) {
    return mutationIssueOutcome(
      document,
      "authority.feature-not-found",
      "$.operation.featureId",
      "Feature ID does not exist",
    );
  }
  return { document: { ...document, features }, diagnostics: [] };
}

function addPrimerEdit(document: MoleculeDocument, operation: AddPrimerOperation): MutationOutcome {
  if (document.primers.some((primer) => primer.id === operation.primer.id)) {
    return mutationIssueOutcome(
      document,
      "authority.primer-exists",
      "$.operation.primer.id",
      "Primer ID already exists",
    );
  }
  return {
    document: { ...document, primers: [...document.primers, operation.primer] },
    diagnostics: [],
  };
}

function updatePrimerEdit(
  document: MoleculeDocument,
  operation: UpdatePrimerOperation,
): MutationOutcome {
  const index = document.primers.findIndex((primer) => primer.id === operation.primerId);
  if (index < 0) {
    return mutationIssueOutcome(
      document,
      "authority.primer-not-found",
      "$.operation.primerId",
      "Primer ID does not exist",
    );
  }
  const primers = [...document.primers];
  primers[index] = operation.primer;
  return { document: { ...document, primers }, diagnostics: [] };
}

function removePrimerEdit(
  document: MoleculeDocument,
  operation: RemovePrimerOperation,
): MutationOutcome {
  const primers = document.primers.filter((primer) => primer.id !== operation.primerId);
  if (primers.length === document.primers.length) {
    return mutationIssueOutcome(
      document,
      "authority.primer-not-found",
      "$.operation.primerId",
      "Primer ID does not exist",
    );
  }
  return { document: { ...document, primers }, diagnostics: [] };
}

function addTranslationEdit(
  document: MoleculeDocument,
  operation: AddTranslationOperation,
): MutationOutcome {
  if (document.translations.some((translation) => translation.id === operation.translation.id)) {
    return mutationIssueOutcome(
      document,
      "authority.translation-exists",
      "$.operation.translation.id",
      "Translation ID already exists",
    );
  }
  return {
    document: {
      ...document,
      translations: [...document.translations, operation.translation],
    },
    diagnostics: [],
  };
}

function updateTranslationEdit(
  document: MoleculeDocument,
  operation: UpdateTranslationOperation,
): MutationOutcome {
  const index = document.translations.findIndex(
    (translation) => translation.id === operation.translationId,
  );
  if (index < 0) {
    return mutationIssueOutcome(
      document,
      "authority.translation-not-found",
      "$.operation.translationId",
      "Translation ID does not exist",
    );
  }
  const translations = [...document.translations];
  translations[index] = operation.translation;
  return { document: { ...document, translations }, diagnostics: [] };
}

function removeTranslationEdit(
  document: MoleculeDocument,
  operation: RemoveTranslationOperation,
): MutationOutcome {
  const translations = document.translations.filter(
    (translation) => translation.id !== operation.translationId,
  );
  if (translations.length === document.translations.length) {
    return mutationIssueOutcome(
      document,
      "authority.translation-not-found",
      "$.operation.translationId",
      "Translation ID does not exist",
    );
  }
  return { document: { ...document, translations }, diagnostics: [] };
}

function setTopologyEdit(
  document: MoleculeDocument,
  operation: SetTopologyOperation,
): MutationOutcome {
  if (operation.topology === "circular" && operation.origin !== null && operation.origin !== 0) {
    return mutationIssueOutcome(
      document,
      "authority.origin-unsupported",
      "$.operation.origin",
      "Nonzero circular origin requires origin-rotation semantics that are not specified; only origin 0 is supported",
    );
  }
  return { document: { ...document, topology: operation.topology }, diagnostics: [] };
}

function setMethylationEdit(
  document: MoleculeDocument,
  operation: SetMethylationOperation,
): MutationOutcome {
  return { document: { ...document, methylation: operation.flags }, diagnostics: [] };
}

function setDocumentPropertiesEdit(
  document: MoleculeDocument,
  operation: SetDocumentPropertiesOperation,
): MutationOutcome {
  const metadata: JsonObject = {
    ...document.metadata,
    properties: toJsonObject(operation.properties),
  };
  const next =
    operation.name === undefined
      ? { ...document, metadata }
      : { ...document, name: operation.name, metadata };
  return { document: next, diagnostics: [] };
}

function compoundEdit(document: MoleculeDocument, operation: CompoundOperation): MutationOutcome {
  const diagnostics: Diagnostic[] = [];
  let draft = document;
  for (const edit of operation.edits) {
    const outcome = applyMutationToDocument(draft, edit);
    diagnostics.push(...outcome.diagnostics);
    draft = outcome.document;
    if (hasError(outcome.diagnostics)) {
      break;
    }
  }
  return { document: draft, diagnostics };
}

type DocumentMutationEdits = {
  readonly [K in MutationOperation["kind"]]: (
    document: MoleculeDocument,
    operation: Extract<MutationOperation, { kind: K }>,
  ) => MutationOutcome;
};

/** One document edit per mutation kind; the map is total over the discriminant. */
const DOCUMENT_MUTATION_EDITS: DocumentMutationEdits = {
  insert: insertEdit,
  delete: deleteEdit,
  replace: replaceEdit,
  "reverse-complement": reverseComplementEdit,
  "add-feature": addFeatureEdit,
  "update-feature": updateFeatureEdit,
  "remove-feature": removeFeatureEdit,
  "add-primer": addPrimerEdit,
  "update-primer": updatePrimerEdit,
  "remove-primer": removePrimerEdit,
  "add-translation": addTranslationEdit,
  "update-translation": updateTranslationEdit,
  "remove-translation": removeTranslationEdit,
  "set-topology": setTopologyEdit,
  "set-methylation": setMethylationEdit,
  "set-document-properties": setDocumentPropertiesEdit,
  compound: compoundEdit,
};

function applyMutationToDocument(
  document: MoleculeDocument,
  operation: MutationOperation,
): MutationOutcome {
  // Reason: DOCUMENT_MUTATION_EDITS is total over `MutationOperation["kind"]`,
  // so the indexed edit always accepts this operation; the widening only
  // satisfies the compiler.
  const edit = DOCUMENT_MUTATION_EDITS[operation.kind] as (
    document: MoleculeDocument,
    operation: MutationOperation,
  ) => MutationOutcome;
  return edit(document, operation);
}

export function restoreAuthorityCheckpoint(
  input: unknown,
  options: AuthorityOptions = {},
): ValidationResult<DocumentAuthority> {
  return DocumentAuthority.restoreFromCheckpoint(input, options);
}
