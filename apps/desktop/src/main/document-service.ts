/**
 * Crash-safe document service.
 *
 * This module is Electron-free and filesystem-free: every effect arrives through
 * an injected port, so unit tests exercise the real open/save/save-as/autosave
 * and recovery logic with an in-memory filesystem. The Electron main process
 * supplies Node and dialog ports.
 *
 * Invariants:
 * - The saved target is never opened for writing or truncated. Saves use the
 *   formats recovery contract: sibling temporary file, fsync, atomic rename.
 * - The renderer never sends or receives a path. The service owns the only
 *   `documentId` -> path mapping, and every session token is opaque.
 * - Autosave writes only the sibling journal, never the saved file.
 * - Every read is bounded by the formats size limits before parsing.
 */
import {
  createRootHistory,
  gelDocumentFromDraft,
  isGelDocument,
  moleculeDocumentFromDraft,
  parseGelDocument,
  parseHistoryGraph,
  parseMoleculeDocument,
  parseSaveRequest,
  SCHEMA_VERSION,
  stableJson,
  withoutActiveDocumentMetadata,
  withoutNativePreservationContext,
  type Diagnostic,
  type DocumentRepository,
  type GelDocument,
  type HistoryGraph,
  type LoadResult,
  type MoleculeDocument,
  type PrimerHybridizationPolicy,
  type SaveRequest,
  type SaveResult,
  type Timestamp,
} from "@slapgene/core";
import path from "node:path";

import {
  decodeRecoveryJournal,
  decideRecovery,
  encodeRecoveryJournal,
  executeJournalDiscard,
  looksLikeFastaText,
  parseBed,
  parseGff3,
  parseMoleculeDocuments,
  parsePlainTextSequence,
  planDurableWrite,
  historyFingerprint,
  readProjectFile,
  reconcileNativePersistence,
  setProjectDocumentHybridization,
  upsertProjectDocument,
  writeProjectFile,
  diagnostic,
  fileBindingsEqual,
  RECOVERY_JOURNAL_LIMITS,
  RECOVERY_JOURNAL_SUFFIX,
  type DocumentRepositoryOptions,
  type FeatureTrackGroup,
  type FileBinding,
  type MoleculeDocumentSet,
  type ProjectFile,
  type RecoveryJournalPayload,
  type RecoverySavedState,
  type RecoveryTargetState,
} from "@slapgene/formats";

import {
  DOCUMENT_FORMAT_IDS,
  documentRefusal,
  isDocumentFormatId,
  type CreateDocumentPayload,
  type CreateGelDocumentPayload,
  type DocumentAutosaveResponse,
  type DocumentAutosaveSuccess,
  type DocumentCreateResponse,
  type DocumentExportPayload,
  type DocumentExportResponse,
  type DocumentExportSuccess,
  type DocumentFormatId,
  type DocumentHybridizationPayload,
  type DocumentIdPayload,
  type DocumentOpenAnyResponse,
  type DocumentOpenResponse,
  type DocumentOpenSuccess,
  type DroppedFilePayload,
  type DocumentRefusal,
  type DocumentSavePayload,
  type DocumentSaveResponse,
  type DocumentSaveSuccess,
  type GelDocumentCreateResponse,
  type GelDocumentOpenSuccess,
  type GelDocumentSaveResponse,
  type ImportFeaturesPayload,
  type ImportFeaturesResponse,
  type InspectRecordsResponse,
  type OpenRecordsPayload,
  type OpenRecordsResponse,
  type OperationResponse,
  type RecordFailureSummary,
  type RecordSummary,
  type RecoveryEntry,
  type RecoveryIdPayload,
  type RecoveryListResponse,
  type RegisterRecoveredAncestorPayload,
  type SaveGelDocumentPayload,
} from "../shared/ipc";
import { NEW_DOCUMENT_FORMATS } from "../shared/document-creation";
import { appendCreatedHistory, createdDocumentHistory } from "./created-history";
import {
  detectDocumentFormat,
  documentByteLimit,
  documentExtension,
  isWritableFormatId,
  pathMatchesFormat,
} from "./document-format";
import {
  preflightNativeHistorySource,
  preflightNativeHistoryTarget,
  type NativeHistorySavePreflightRefusal,
} from "./history-save-preflight";
import {
  EMPTY_RECOVERY_INDEX,
  parseRecoveryIndex,
  serializeRecoveryIndex,
  type RecoveryIndex,
  type RecoveryIndexEntry,
} from "./recovery-index";
import {
  authorizeDialogTarget,
  authorizeNewTarget,
  authorizeSessionTarget,
  currentWriteEpoch,
  GuardedWriteError,
  writeGuardedDurably,
  type FileCapture,
  type GuardedWritePort,
  type TargetAuthorization,
} from "./durable-export";

export type { RecoveryIndexEntry } from "./recovery-index";

/** Filesystem surface the service needs. All calls are synchronous ports. */
export interface DocumentFilePort extends GuardedWritePort {
  /** Read a whole file. Throws when missing or unreadable. */
  readFile(path: string): Uint8Array;
  /** Byte size, or null when the path does not exist. */
  statSize(path: string): number | null;
}

export interface DocumentDialogPort {
  pickOpenPath(): Promise<string | null>;
  /**
   * Save dialog for a document or a tabular export. A primer order is always
   * tab-delimited, so it passes its purpose to keep the sheet and filters
   * truthful instead of reusing the feature export's tab/comma choice.
   */
  pickSavePath(suggestedName: string, purpose?: "primer-export"): Promise<string | null>;
  /** Save dialog for plain-text exports; the extension is `.tsv`. */
  pickTsvSavePath(suggestedName: string): Promise<string | null>;
  /** Save dialog for the gel fragment list; the extension is `.tsv`. */
  pickGelFragmentSavePath(suggestedName: string): Promise<string | null>;
  /** Choose an annotation track (GFF3 or BED) for feature import. */
  pickFeatureTrackPath(): Promise<string | null>;
}

/** Main-process-only description of an open session. The path never crosses IPC. */
export interface DocumentSessionInfo {
  /**
   * The saved target, or null for a document that has never been saved. A
   * collection entry names a path, so a pathless session has no entry to add.
   */
  readonly path: string | null;
  readonly name: string;
  readonly formatId: DocumentFormatId;
}

export interface DocumentClockPort {
  now(): Timestamp;
}

export interface RecoveryIndexPort {
  readRecoveryIndex(): string | null;
  writeRecoveryIndex(text: string): void;
}

export interface DocumentIdPort {
  documentToken(): string;
  recoveryId(): string;
  writeToken(): string;
  collectionId(): string;
  recentId(): string;
}

export interface DocumentServicePorts {
  readonly files: DocumentFilePort;
  readonly dialogs: DocumentDialogPort;
  readonly clock: DocumentClockPort;
  readonly userData: RecoveryIndexPort;
  readonly ids: DocumentIdPort;
  readonly createRepository: (options: DocumentRepositoryOptions) => DocumentRepository;
  /** Receives the main-process-only identity of every successfully opened path. */
  readonly onOpened?: (session: DocumentSessionInfo & { readonly path: string }) => void;
}

export interface DocumentService {
  /**
   * Register a session for a document that was typed or produced in the
   * renderer. It has no path until Save or Save As chooses one; the canonical
   * document id and the opaque session token are both minted here.
   */
  create(payload: CreateDocumentPayload): Promise<DocumentCreateResponse>;
  /** Renderer Open: may return a molecule or a gel analysis document. */
  openAny(): Promise<DocumentOpenAnyResponse>;
  /**
   * Open an OS-dropped file whose path was resolved by the trusted preload. The
   * service re-checks the target and delegates to the same bounded open path,
   * with a DNA-only guard: a gel, a protein, a failed parse or a file with more
   * than one record is refused by name before any session is registered.
   */
  openDroppedFile(payload: DroppedFilePayload): Promise<DocumentOpenAnyResponse>;
  /**
   * Renderer Open for a file that may hold several records. One record keeps
   * the ordinary open path; several records return an inspection that names
   * them without opening any.
   */
  inspectRecords(): Promise<InspectRecordsResponse>;
  /** Open the records the user chose from an inspection. */
  openRecords(payload: OpenRecordsPayload): Promise<OpenRecordsResponse>;
  /**
   * Register a separate, pathless session for an independent recovered
   * ancestor. The recovered document and its v2 History arrive already
   * projected under fresh runtime identities; Main validates both against the
   * canonical ownership and current-snapshot contract before registering.
   */
  registerRecoveredAncestor(
    payload: RegisterRecoveredAncestorPayload,
  ): Promise<DocumentOpenResponse>;
  /** Read a GFF3/BED track and return its features for one open document. */
  importFeatures(payload: ImportFeaturesPayload): Promise<ImportFeaturesResponse>;
  /** Molecule-only open, used by collection/recent and by unit contracts. */
  open(): Promise<DocumentOpenResponse>;
  /** Open a path selected by the main process (collection/recent entry). */
  openPath(targetPath: string): Promise<DocumentOpenResponse>;
  /**
   * Open a path delivered by an operating-system file-open event. Main owns
   * the path; the same bounded open path and document authority are used, and
   * a project gel is returned through the ordinary document-open union.
   */
  openOsPath(targetPath: string): Promise<DocumentOpenAnyResponse>;
  createGel(payload: CreateGelDocumentPayload): Promise<GelDocumentCreateResponse>;
  saveGel(payload: SaveGelDocumentPayload): Promise<GelDocumentSaveResponse>;
  saveGelAs(payload: SaveGelDocumentPayload): Promise<GelDocumentSaveResponse>;
  save(payload: DocumentSavePayload): Promise<DocumentSaveResponse>;
  saveAs(payload: DocumentSavePayload): Promise<DocumentSaveResponse>;
  export(payload: DocumentExportPayload): Promise<DocumentExportResponse>;
  autosave(payload: DocumentSavePayload): Promise<DocumentAutosaveResponse>;
  listRecoveryEntries(): Promise<RecoveryListResponse>;
  restoreRecoveryEntry(payload: RecoveryIdPayload): Promise<DocumentOpenResponse>;
  discardRecoveryEntry(payload: RecoveryIdPayload): Promise<OperationResponse>;
  close(payload: DocumentIdPayload): Promise<OperationResponse>;
  /**
   * Replace or clear the active project document's hybridization override.
   * This is a manifest-only write: no document command, revision or History.
   */
  setHybridization(payload: DocumentHybridizationPayload): Promise<OperationResponse>;
  /** Path-free lookup used by the collection service. */
  sessionInfo(documentId: string): DocumentSessionInfo | null;
  /**
   * Main-process-only source binding of an open session, used to refuse a
   * History export that would overwrite its active source through any alias.
   */
  sourceBinding(documentId: string): FileBinding | null;
  /** Main-only target alias check used to protect active sessions from batch writes. */
  isTargetOpen(targetPath: string): boolean;
}

interface DocumentSession {
  readonly token: string;
  /** A gel session has no molecule repository and never enters OVE. */
  readonly kind: "molecule" | "gel";
  /**
   * null until Save As (or Save on a new document) picks a location. A session
   * is registered by create or open only; a save path never registers one.
   */
  path: string | null;
  formatId: DocumentFormatId;
  readonly canonicalDocumentId: string;
  savedRevision: number | null;
  savedHistoryFingerprint: string | null;
  name: string;
  /** null exactly while `path` is null: there is no target to write yet. */
  repository: DocumentRepository | null;
  /** Exact identity/fingerprint of the bytes this session last observed saved. */
  sourceBinding: FileBinding | null;
  /** Binding of the sibling recovery journal this session last wrote, if any. */
  journalBinding: FileBinding | null;
  /** Target path the owned journal belongs to, or null when none is owned. */
  journalTargetPath: string | null;
  /**
   * The most recent canonical document this session is known to hold, used as
   * an import target. It is the opened or created document, then whatever the
   * renderer last saved or journaled; main never parses a file to guess it.
   */
  lastDocument: MoleculeDocument | null;
  /**
   * The project-stored hybridization override, or null for the application
   * default. Only an `.sdna` project session can carry one.
   */
  hybridizationPolicy?: PrimerHybridizationPolicy | null;
}

function failure(
  code: Parameters<typeof documentRefusal>[0],
  message: string,
  diagnostics: readonly Diagnostic[] = [],
): DocumentRefusal {
  return documentRefusal(code, message, diagnostics);
}

function isKnownFormat(value: string): value is DocumentFormatId {
  return isDocumentFormatId(value);
}

const REDACTED_PATH = "[path]";

const SUPPORTED_FORMATS_MESSAGE =
  "Only .dna, GenBank, FASTA, FASTQ, EMBL and .sdna files are supported";

/** A source port takes one DNA molecule; the refusal never names a path. */
const DNA_SOURCE_ONLY_MESSAGE =
  "The dropped file is not a single-record DNA molecule; a source port needs one single-record DNA file";

/** Drops do not open the record chooser, so point the user at Browse instead. */
const MULTI_RECORD_DROP_MESSAGE =
  "The dropped file holds more than one record; use Browse to open a multi-record file and choose a record";

/**
 * A codec rejection already names the defect (for example
 * `codec.fastq.quality-length-mismatch`). Surface the first error diagnostic in
 * the refusal message so the user sees the reason without opening a log, while
 * the full diagnostic list still travels to the renderer.
 */
function rejectionMessage(fallback: string, diagnostics: readonly Diagnostic[]): string {
  const primary = diagnostics.find((entry) => entry.severity === "error");
  return primary === undefined ? fallback : `${fallback}: ${primary.message}`;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** "The new document was refused: <first error>", or the schema-only phrase. */
function refusedDocumentMessage(subject: string, diagnostics: readonly Diagnostic[]): string {
  const primary = diagnostics.find((entry) => entry.severity === "error");
  return primary === undefined
    ? `${subject} was refused by the document schema`
    : `${subject} was refused: ${primary.message}`;
}

/**
 * Parent directory of a target path, matching the formats write plan. The
 * directory is only used to strip the parent from diagnostics that leave the
 * main process; it is never passed to the renderer.
 */
function parentDirectory(targetPath: string): string {
  const slash = Math.max(targetPath.lastIndexOf("/"), targetPath.lastIndexOf("\\"));
  if (slash < 0) return ".";
  if (slash === 0) return targetPath.slice(0, 1);
  // A Windows drive-root target (C:\file or C:/file) has the drive root as its
  // parent, not the process's current directory on that drive.
  if (slash === 2 && targetPath.charAt(1) === ":") return targetPath.slice(0, 3);
  return targetPath.slice(0, slash);
}

/** Remove a known filesystem target and its directory from renderer-facing text. */
function redactPathText(text: string, targetPath: string): string {
  if (targetPath.length === 0) return text;
  let redacted = text.split(targetPath).join(REDACTED_PATH);
  const parent = parentDirectory(targetPath);
  if (parent !== targetPath && parent !== ".") {
    redacted = redacted.split(parent).join(REDACTED_PATH);
  }
  return redacted;
}

function redactRefusal(refusal: DocumentRefusal, targetPath: string): DocumentRefusal {
  return {
    ...refusal,
    message: redactPathText(refusal.message, targetPath),
    diagnostics: refusal.diagnostics.map((entry) => ({
      ...entry,
      message: redactPathText(entry.message, targetPath),
    })),
  };
}

/**
 * The reconciled project document and History when the repository's write
 * normalization changed the request, or null for an ordinary save. The project
 * repository applies the same write-phase reconciliation before encoding, so
 * this names the exact state that was written without resending it on every
 * save.
 */
function reconciledSaveState(
  formatId: DocumentFormatId,
  document: MoleculeDocument,
  history: HistoryGraph | null,
): { readonly document: MoleculeDocument; readonly history: HistoryGraph | null } | null {
  if (formatId !== DOCUMENT_FORMAT_IDS.opengeneProject) return null;
  let nextDocument = document;
  let nextHistory = history;
  let changed = false;
  // Reason: the repository and project writer reconcile until stable; converge
  // the response the same way so it names the exact persisted state.
  for (let pass = 0; pass < 3; pass += 1) {
    const step = reconcileNativePersistence(nextDocument, nextHistory, { phase: "write" });
    if (!step.changed) break;
    changed = true;
    nextDocument = step.document;
    nextHistory = step.history;
  }
  if (!changed) return null;
  // Reason: reconciliation reuses the request document as the current History
  // snapshot even when fields are identical; only a canonical write change is
  // worth returning over IPC.
  if (
    stableJson(nextDocument) === stableJson(document) &&
    stableJson(nextHistory) === stableJson(history)
  ) {
    return null;
  }
  return { document: nextDocument, history: nextHistory };
}

export function createDocumentService(ports: DocumentServicePorts): DocumentService {
  const sessions = new Map<string, DocumentSession>();
  /**
   * Inspected multi-record files, keyed by the opaque token the chooser holds.
   * Only the parsed documents live here: no path is re-read and no file is
   * reparsed when the user opens the records they chose.
   */
  const inspections = new Map<
    string,
    {
      readonly name: string;
      readonly formatId: DocumentFormatId;
      readonly set: MoleculeDocumentSet;
      readonly binding: FileBinding | null;
    }
  >();

  function readBytes(path: string): Uint8Array | null {
    try {
      return ports.files.readFile(path);
    } catch {
      return null;
    }
  }

  function journalPathFor(targetPath: string): string {
    return `${targetPath}${RECOVERY_JOURNAL_SUFFIX}`;
  }

  function guardRefusal(
    code: Parameters<typeof failure>[0],
    error: GuardedWriteError,
  ): DocumentRefusal {
    return failure(code, error.message, [diagnostic(`write.${error.code}`, "$", error.message)]);
  }

  /**
   * Retire a session-owned recovery journal only after a confirmed durable
   * target save. An untracked or externally changed journal is preserved, not
   * silently discarded; a failed remove leaves the binding in place.
   */
  function clearOwnedJournalWhenAbsent(session: DocumentSession, journalPath: string): void {
    let absent = false;
    try {
      absent = ports.files.observeTarget(journalPath).status === "absent";
    } catch {
      return;
    }
    if (absent) {
      session.journalBinding = null;
      session.journalTargetPath = null;
    }
  }

  function discardOwnedJournal(session: DocumentSession, targetPath: string): void {
    if (session.journalTargetPath !== targetPath || session.journalBinding === null) {
      return;
    }
    const journalPath = journalPathFor(targetPath);
    let observed: ReturnType<DocumentFilePort["observeTarget"]>;
    try {
      observed = ports.files.observeTarget(journalPath);
    } catch {
      return;
    }
    if (observed.status === "absent") {
      session.journalBinding = null;
      session.journalTargetPath = null;
      return;
    }
    if (
      observed.status !== "present" ||
      !fileBindingsEqual(observed.binding, session.journalBinding)
    ) {
      return;
    }
    const planned = planDurableWrite(targetPath, ports.ids.writeToken());
    if (!planned.ok) return;
    try {
      executeJournalDiscard(ports.files, planned.value);
    } catch {
      clearOwnedJournalWhenAbsent(session, journalPath);
      return;
    }
    session.journalBinding = null;
    session.journalTargetPath = null;
  }

  /**
   * Read a sibling journal that is safe to rebind: it must be bound to the
   * exact target this write replaces, and an owned journal must still match the
   * session's last observed journal binding.
   */
  function captureJournalForRebind(
    journalPath: string,
    ownedBinding: FileBinding | null,
    previousBinding: FileBinding,
  ): { readonly payload: RecoveryJournalPayload; readonly binding: FileBinding } | null {
    let size: number | null;
    try {
      size = ports.files.statSize(journalPath);
    } catch {
      return null;
    }
    if (size === null || size > RECOVERY_JOURNAL_LIMITS.maxJournalBytes) return null;
    let captured: FileCapture;
    try {
      captured = ports.files.captureFile(journalPath);
    } catch {
      return null;
    }
    if (captured.status !== "captured") return null;
    if (ownedBinding !== null && !fileBindingsEqual(captured.binding, ownedBinding)) {
      return null;
    }
    const decoded = decodeRecoveryJournal(captured.bytes);
    if (!decoded.ok) return null;
    if (!fileBindingsEqual(decoded.value.payload.targetBinding, previousBinding)) return null;
    return { payload: decoded.value.payload, binding: captured.binding };
  }

  /**
   * Keep a session-owned recovery journal usable after this session's
   * manifest-only write replaces its exact bound target. Any unowned or
   * differently-bound journal is preserved untouched: it is stale against the
   * replacement bytes and must remain unpromotable rather than be rebound.
   */
  function rebindJournalForReplacedTarget(
    session: DocumentSession,
    targetPath: string,
    previousBinding: FileBinding,
    newBinding: FileBinding,
  ): void {
    const journalPath = journalPathFor(targetPath);
    const ownedBinding = session.journalTargetPath === targetPath ? session.journalBinding : null;
    if (ownedBinding === null) return;
    const current = captureJournalForRebind(journalPath, ownedBinding, previousBinding);
    if (current === null) return;
    const encoded = encodeRecoveryJournal({
      ...current.payload,
      targetBinding: newBinding,
    });
    if (!encoded.ok) return;
    const written = writeGuardedDurably(
      ports.files,
      authorizeSessionTarget(journalPath, current.binding, "recovery", [newBinding]),
      encoded.value,
    );
    if (!written.ok) return;
    session.journalBinding = written.binding;
    session.journalTargetPath = targetPath;
  }

  /** Refresh a sibling journal only when an explicit write keeps the session's own bound target alive. */
  function rebindSessionTargetJournal(
    session: DocumentSession | undefined,
    targetPath: string,
    authorization: TargetAuthorization,
    newBinding: FileBinding,
  ): void {
    if (session === undefined || session.path !== targetPath) return;
    if (authorization.mode !== "replace") return;
    const sourceBinding = session.sourceBinding;
    if (sourceBinding === null || !fileBindingsEqual(authorization.expected, sourceBinding)) {
      return;
    }
    rebindJournalForReplacedTarget(session, targetPath, authorization.expected, newBinding);
  }

  /**
   * Replace or create one target through the shared guarded-write boundary.
   * The caller must supply the authorization captured at the session baseline,
   * dialog selection, or new-target check; this helper never infers one from a
   * path string alone.
   */
  function writeTargetGuarded(
    targetPath: string,
    bytes: Uint8Array,
    authorization: TargetAuthorization,
    options: {
      readonly discardJournal?: boolean;
      readonly rebindJournal?: boolean;
      readonly session?: DocumentSession;
    } = {},
  ): FileBinding {
    const result = writeGuardedDurably(ports.files, authorization, bytes);
    if (!result.ok) throw result.error;
    if ((options.discardJournal ?? true) && options.session !== undefined) {
      discardOwnedJournal(options.session, targetPath);
    }
    if (options.rebindJournal === true) {
      rebindSessionTargetJournal(options.session, targetPath, authorization, result.binding);
    }
    return result.binding;
  }

  function normalSaveAuthorization(session: DocumentSession): TargetAuthorization {
    if (session.path === null || session.sourceBinding === null) {
      throw new GuardedWriteError(
        "identity-unavailable",
        "The session has no exact saved source binding; refusing to overwrite a file",
      );
    }
    return authorizeSessionTarget(session.path, session.sourceBinding, "save");
  }

  /**
   * Format a native History preflight refusal through the existing save or
   * export result contract and redact the chosen path before it leaves Main.
   */
  function historyPreflightFailure(
    refusal: NativeHistorySavePreflightRefusal,
    operation: "save" | "export",
    targetPath: string | null,
  ): DocumentRefusal {
    const code = operation === "save" ? "save-failed" : "export-failed";
    const fallback =
      operation === "save"
        ? "The save was rejected and no bytes were written"
        : `The export was rejected (${refusal.reason}); no bytes were written`;
    const formatted = failure(
      code,
      rejectionMessage(fallback, refusal.diagnostics),
      refusal.diagnostics,
    );
    return targetPath === null ? formatted : redactRefusal(formatted, targetPath);
  }

  function preflightSourceHistoryRefusal(
    formatId: DocumentFormatId,
    document: MoleculeDocument,
    history: HistoryGraph | null,
    operation: "save" | "export",
    targetPath: string | null,
  ): DocumentRefusal | null {
    const refusal = preflightNativeHistorySource({ formatId, document, history });
    return refusal === null ? null : historyPreflightFailure(refusal, operation, targetPath);
  }

  /**
   * Run the source preflight for a saved session without changing the existing
   * stale-revision precedence: a same-or-older revision still reaches the
   * repository's stale refusal.
   */
  function preflightSavedSourceHistory(
    session: DocumentSession,
    payload: DocumentSavePayload,
  ): DocumentRefusal | null {
    if (session.path === null) return null;
    if (session.savedRevision !== null && payload.document.revision <= session.savedRevision) {
      return null;
    }
    return preflightSourceHistoryRefusal(
      session.formatId,
      payload.document,
      payload.history,
      "save",
      session.path,
    );
  }

  /**
   * Read an existing destination for the native History target check only when
   * it is a bounded `.dna` file that can be captured. Unreadable, missing or
   * oversized targets fall through to the existing authorization and guarded
   * write refusals instead of inventing a different error.
   */
  function existingTargetBytesForHistoryPreflight(
    targetPath: string,
    formatId: DocumentFormatId,
  ): Uint8Array | null {
    if (formatId !== DOCUMENT_FORMAT_IDS.snapgeneDna) return null;
    const limit = documentByteLimit(formatId);
    let size: number | null;
    try {
      size = ports.files.statSize(targetPath);
    } catch {
      return null;
    }
    if (size === null || size > limit) return null;
    try {
      const captured = ports.files.captureFile(targetPath);
      if (captured.status !== "captured") return null;
      if (captured.bytes.length > limit) return null;
      return captured.bytes;
    } catch {
      return null;
    }
  }

  function preflightTargetHistoryRefusal(
    targetPath: string,
    formatId: DocumentFormatId,
    operation: "save" | "export",
  ): DocumentRefusal | null {
    const existingBytes = existingTargetBytesForHistoryPreflight(targetPath, formatId);
    if (existingBytes === null) return null;
    const refusal = preflightNativeHistoryTarget({ formatId, existingBytes });
    return refusal === null ? null : historyPreflightFailure(refusal, operation, targetPath);
  }

  function buildRepository(input: {
    readonly formatId: DocumentFormatId;
    readonly targetPath: string;
    readonly documentId?: string;
    readonly writable: boolean;
    readonly initialBytes?: Uint8Array;
    readonly writeBytes?: (bytes: Uint8Array) => void;
  }): DocumentRepository {
    const formatId = input.formatId;
    if (!isWritableFormatId(formatId)) {
      // Reason: plain text is import-only. Every caller refuses it before this
      // point; throwing keeps the repository's writable format set honest
      // instead of widening the port with a format that has no codec writer.
      throw new RangeError(`Format ${JSON.stringify(formatId)} has no writer`);
    }
    let initialBytes = input.initialBytes;
    const store = {
      read: (): Uint8Array | null => {
        if (initialBytes !== undefined) {
          const bytes = initialBytes;
          initialBytes = undefined;
          return bytes;
        }
        return readBytes(input.targetPath);
      },
      write: (bytes: Uint8Array): void => {
        if (!input.writable || input.writeBytes === undefined) {
          throw new Error("read-only byte store");
        }
        input.writeBytes(bytes);
      },
    };
    const displayName = baseName(input.targetPath);
    const options: DocumentRepositoryOptions =
      input.documentId === undefined
        ? { formatId, store, now: () => ports.clock.now(), displayName }
        : {
            formatId,
            store,
            now: () => ports.clock.now(),
            documentId: input.documentId,
            displayName,
          };
    return ports.createRepository(options);
  }

  function readIndex(): RecoveryIndex {
    try {
      return parseRecoveryIndex(ports.userData.readRecoveryIndex());
    } catch {
      return EMPTY_RECOVERY_INDEX;
    }
  }

  function writeIndex(index: RecoveryIndex): boolean {
    try {
      ports.userData.writeRecoveryIndex(serializeRecoveryIndex(index));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Record a target that may own a journal. Returns true when the index now
   * contains an entry for the target, either from this write or because an
   * earlier write already persisted it. Autosave depends on this: a journal the
   * index cannot name is not discoverable after a restart.
   */
  function recoveryIndexEntry(
    session: DocumentSession,
    targetPath: string,
    existing: RecoveryIndexEntry | undefined,
    targetBinding: FileBinding,
  ): RecoveryIndexEntry {
    const recoveryId = existing?.recoveryId ?? ports.ids.recoveryId();
    return {
      recoveryId,
      targetPath,
      formatId: session.formatId,
      documentId: session.canonicalDocumentId,
      targetBinding,
    };
  }

  function withRecoveryEntry(
    index: RecoveryIndex,
    targetPath: string,
    entry: RecoveryIndexEntry,
  ): readonly RecoveryIndexEntry[] {
    if (index.entries.some((candidate) => candidate.targetPath === targetPath)) {
      return index.entries.map((candidate) =>
        candidate.targetPath === targetPath ? entry : candidate,
      );
    }
    return [...index.entries, entry];
  }

  function previousEntryStillNamesSession(
    existing: RecoveryIndexEntry | undefined,
    session: DocumentSession,
  ): boolean {
    if (existing === undefined) return false;
    return (
      existing.documentId === session.canonicalDocumentId && existing.formatId === session.formatId
    );
  }

  function rememberTarget(session: DocumentSession): boolean {
    if (session.path === null || session.sourceBinding === null) return false;
    const targetPath = session.path;
    const index = readIndex();
    const existing = index.entries.find((entry) => entry.targetPath === targetPath);
    const entry = recoveryIndexEntry(session, targetPath, existing, session.sourceBinding);
    const persisted = writeIndex({ entries: withRecoveryEntry(index, targetPath, entry) });
    if (persisted) return true;
    // The write failed: the previous entry is still on disk. It is only
    // sufficient if it names this session's document and format, because the
    // journal payload carries the session's canonical document id and recovery
    // compares the two.
    return previousEntryStillNamesSession(existing, session);
  }

  function forgetTarget(targetPath: string): void {
    const index = readIndex();
    const entries = index.entries.filter((entry) => entry.targetPath !== targetPath);
    if (entries.length !== index.entries.length) writeIndex({ entries });
  }

  function findEntry(recoveryId: string): RecoveryIndexEntry | null {
    return readIndex().entries.find((entry) => entry.recoveryId === recoveryId) ?? null;
  }

  interface SavedTargetRead {
    readonly state: RecoveryTargetState;
    readonly saved: RecoverySavedState | null;
    readonly diagnostics: readonly Diagnostic[];
  }

  async function readSavedState(entry: RecoveryIndexEntry): Promise<SavedTargetRead> {
    let captured: FileCapture;
    try {
      captured = ports.files.captureFile(entry.targetPath);
    } catch {
      return { state: { status: "unreadable" }, saved: null, diagnostics: [] };
    }
    if (captured.status === "missing") {
      return { state: { status: "missing" }, saved: null, diagnostics: [] };
    }
    if (captured.status === "unreadable") {
      return {
        state: {
          status: "unreadable",
          ...(captured.message === undefined ? {} : { message: captured.message }),
        },
        saved: null,
        diagnostics: [],
      };
    }
    if (captured.status === "invalid") {
      return {
        state: {
          status: "invalid",
          ...(captured.message === undefined ? {} : { message: captured.message }),
        },
        saved: null,
        diagnostics: [],
      };
    }
    const repository = buildRepository({
      formatId: entry.formatId,
      targetPath: entry.targetPath,
      documentId: entry.documentId,
      writable: false,
      initialBytes: captured.bytes,
    });
    const loaded = await repository.load(entry.documentId);
    if (loaded.status !== "loaded") {
      return { state: { status: "invalid" }, saved: null, diagnostics: [] };
    }
    return {
      state: { status: "present", binding: captured.binding },
      saved: {
        documentId: loaded.document.documentId,
        revision: loaded.document.revision,
        history: loaded.history,
      },
      diagnostics: loaded.diagnostics,
    };
  }

  function assertSessionPayloadIdentity(
    session: DocumentSession,
    payload: DocumentSavePayload,
  ): DocumentRefusal | null {
    if (payload.document.documentId !== session.canonicalDocumentId) {
      return failure("document-id-mismatch", "document.documentId does not belong to this session");
    }
    if (payload.documentId !== session.token) {
      return failure("document-id-mismatch", "documentId does not belong to this session");
    }
    return null;
  }

  /**
   * Record one durable save on its session and shape the success response,
   * including Main's reconciled state only when the saved payload changed.
   */
  function commitSavedSession(
    session: DocumentSession,
    payload: DocumentSavePayload,
    result: Extract<SaveResult, { readonly status: "saved" }>,
    committed?: { binding: FileBinding | null },
  ): DocumentSaveSuccess {
    if (committed?.binding !== undefined && committed.binding !== null) {
      session.sourceBinding = committed.binding;
    }
    const reconciled = reconciledSaveState(session.formatId, payload.document, payload.history);
    const savedDocument = reconciled?.document ?? payload.document;
    session.savedRevision = result.revision;
    session.savedHistoryFingerprint = result.savePoint.historyFingerprint;
    session.name = savedDocument.name;
    session.lastDocument = savedDocument;
    rememberTarget(session);
    return {
      ok: true,
      documentId: session.token,
      formatId: session.formatId,
      revision: result.revision,
      savedRevision: result.revision,
      savedHistoryFingerprint: result.savePoint.historyFingerprint,
      savedAt: result.savePoint.savedAt,
      diagnostics: result.diagnostics,
      ...(reconciled === null ? {} : { reconciled }),
    };
  }

  async function saveToSession(
    session: DocumentSession,
    payload: DocumentSavePayload,
    repository: DocumentRepository,
    committed?: { binding: FileBinding | null },
  ): Promise<DocumentSaveResponse> {
    if (session.path === null) {
      // Save As is the only way to acquire a target; this guards a caller that
      // reached a pathless session without going through it.
      return failure("save-failed", "The new document has no save location yet");
    }
    const historyRefusal = preflightSavedSourceHistory(session, payload);
    if (historyRefusal !== null) return historyRefusal;
    const request: SaveRequest = {
      schemaVersion: SCHEMA_VERSION,
      baseRevision: payload.document.revision,
      document: payload.document,
      history: payload.history,
    };
    const result = await repository.save(request);
    if (result.status === "rejected") {
      const code =
        result.reason === "stale" ? ("stale-revision" as const) : ("save-failed" as const);
      return redactRefusal(
        failure(
          code,
          result.reason === "stale"
            ? "The document revision is not newer than the saved revision"
            : rejectionMessage(
                "The save was rejected and no bytes were written",
                result.diagnostics,
              ),
          result.diagnostics,
        ),
        session.path,
      );
    }
    return commitSavedSession(session, payload, result, committed);
  }

  type FileProbe =
    | {
        readonly ok: true;
        readonly formatId: DocumentFormatId;
        readonly bytes: Uint8Array;
        readonly binding: FileBinding;
        /** Set when a plain-text file carries bare residues rather than FASTA. */
        readonly plainText: string | null;
      }
    | { readonly ok: false; readonly refusal: DocumentRefusal };

  function decodeUtf8(bytes: Uint8Array): string | null {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return null;
    }
  }

  /** Format detection plus the bounded read, resolving bare text and FASTA text. */
  function probeFile(chosen: string): FileProbe {
    const detected = detectDocumentFormat(chosen);
    if (detected === null) {
      return { ok: false, refusal: failure("unsupported-format", SUPPORTED_FORMATS_MESSAGE) };
    }
    const read = readBoundedFile(chosen, detected);
    if (!read.ok) return read;
    if (detected !== DOCUMENT_FORMAT_IDS.plainText) {
      return {
        ok: true,
        formatId: detected,
        bytes: read.bytes,
        binding: read.binding,
        plainText: null,
      };
    }
    const text = decodeUtf8(read.bytes);
    if (text === null) {
      return {
        ok: false,
        refusal: failure("invalid-file", "The selected file is not valid UTF-8 text"),
      };
    }
    if (!looksLikeFastaText(text)) {
      return {
        ok: true,
        formatId: detected,
        bytes: read.bytes,
        binding: read.binding,
        plainText: text,
      };
    }
    return {
      ok: true,
      formatId: DOCUMENT_FORMAT_IDS.fasta,
      bytes: read.bytes,
      binding: read.binding,
      plainText: null,
    };
  }

  type ProjectOpen =
    | { readonly kind: "gel"; readonly response: DocumentOpenAnyResponse }
    | {
        readonly kind: "molecule";
        readonly documentId: string;
        readonly hybridizationPolicy: PrimerHybridizationPolicy | null;
      }
    | { readonly kind: "refused"; readonly refusal: DocumentRefusal };

  /** The first project record, opened as a gel or continued as a molecule. */
  function openProjectRecord(
    chosen: string,
    token: string,
    bytes: Uint8Array,
    allowGel: boolean,
    binding: FileBinding,
  ): ProjectOpen {
    const decoded = readProjectFile(bytes);
    if (!decoded.ok) {
      return {
        kind: "refused",
        refusal: failure("invalid-file", "The project container is invalid", decoded.diagnostics),
      };
    }
    const record = decoded.value.documents[0];
    if (record === undefined) {
      return {
        kind: "refused",
        refusal: failure("invalid-file", "The project container holds no documents"),
      };
    }
    if (!isGelDocument(record.document)) {
      return {
        kind: "molecule",
        documentId: record.document.documentId,
        hybridizationPolicy: record.hybridization ?? null,
      };
    }
    if (!allowGel) {
      return {
        kind: "refused",
        refusal: failure(
          "unsupported-format",
          "This project stores a gel analysis document, which the molecule open path does not load; open it from File ▸ Open in the application",
          decoded.diagnostics,
        ),
      };
    }
    const document = record.document;
    sessions.set(token, {
      token,
      kind: "gel",
      path: chosen,
      formatId: DOCUMENT_FORMAT_IDS.opengeneProject,
      canonicalDocumentId: document.documentId,
      savedRevision: document.revision,
      savedHistoryFingerprint: null,
      name: document.name,
      repository: null,
      sourceBinding: binding,
      journalBinding: null,
      journalTargetPath: null,
      lastDocument: null,
    });
    const gelSuccess: GelDocumentOpenSuccess = {
      ok: true,
      kind: "gel",
      documentId: token,
      formatId: DOCUMENT_FORMAT_IDS.opengeneProject,
      document,
      savedRevision: document.revision,
      diagnostics: decoded.diagnostics,
    };
    return { kind: "gel", response: gelSuccess };
  }

  /** A failed load names the multi-record case it refused, else its reason. */
  function loadFailure(loaded: {
    readonly diagnostics: readonly Diagnostic[];
    readonly reason: string;
  }): DocumentRefusal {
    const multipleRecords = loaded.diagnostics.find((entry) =>
      entry.code.endsWith(".multiple-records"),
    );
    if (multipleRecords !== undefined) {
      return failure(
        "multiple-records",
        `This file contains more than one record (${multipleRecords.code}). SlapGene opens one document per file, so it is refused instead of being reduced to its first record; split the file or open each record separately.`,
        loaded.diagnostics,
      );
    }
    return failure(
      "invalid-file",
      `The file could not be opened (${loaded.reason})`,
      loaded.diagnostics,
    );
  }

  /**
   * A flat-file parser has no file name, so it falls back to `Untitled`. Only
   * the main process knows the chosen path, and SnapGene names an untitled
   * record after the file (including its extension). A real record name wins; a
   * project record already owns its name and is left alone. The rename is view
   * metadata, not a document edit: revision, History and saved bytes are kept.
   */
  function withFileName(
    document: MoleculeDocument,
    chosen: string,
    formatId: DocumentFormatId,
  ): MoleculeDocument {
    if (formatId === DOCUMENT_FORMAT_IDS.opengeneProject) return document;
    if (!isPlaceholderDocumentName(document.name)) return document;
    const name = baseName(chosen);
    if (name === document.name) return document;
    return withoutNativePreservationContext({ ...document, name });
  }

  /**
   * Keep a loaded History graph aligned when the flat-file display name is
   * applied after parsing. Only the current available snapshot is renamed, and
   * only when it still equals the pre-rename document; the graph is validated
   * again before it can reach the workspace authority.
   */
  function historyForRenamedDocument(
    history: HistoryGraph | null,
    previousDocument: MoleculeDocument,
    document: MoleculeDocument,
  ): HistoryGraph | null {
    if (history === null || previousDocument === document) return history;
    const current = history.states.find((state) => state.stateId === history.currentStateId);
    if (
      current?.kind !== "snapshot" ||
      current.availability !== "available" ||
      stableJson(current.document) !== stableJson(previousDocument)
    ) {
      return history;
    }
    const candidate: HistoryGraph = {
      ...history,
      states: history.states.map((state) => {
        if (state.kind !== "snapshot" || state.availability !== "available") return state;
        if (state.stateId === history.currentStateId) return { ...state, document };
        const sanitized = withoutActiveDocumentMetadata(state.document);
        return sanitized === state.document ? state : { ...state, document: sanitized };
      }),
    };
    const parsed = parseHistoryGraph(candidate);
    return parsed.ok ? parsed.value : history;
  }

  function notifyOpened(session: DocumentSession): void {
    try {
      ports.onOpened?.({
        path: session.path ?? "",
        name: session.name,
        formatId: session.formatId,
      });
    } catch {
      // Recording a recent entry is advisory; a failure must not fail the open.
    }
  }

  /**
   * The open molecule session for a target path, or null.
   *
   * Opening a file that is already open focuses its tab instead of creating a
   * second session: the two sessions would represent the same bytes, and a save
   * in either would silently overwrite the other. Records inside a
   * multi-record file carry no path of their own, so they are never matched
   * here; choosing a different record from the same file stays a second tab.
   */
  function observedTargetIdentity(
    chosen: string,
  ): { readonly canonicalPath: string; readonly fileId: string | null } | null {
    try {
      if (ports.files.observeIdentity !== undefined) {
        const identity = ports.files.observeIdentity(chosen);
        return identity.status === "present"
          ? { canonicalPath: identity.canonicalPath, fileId: identity.fileId }
          : null;
      }
      const observation = ports.files.observeTarget(chosen);
      return observation.status === "present"
        ? {
            canonicalPath: observation.binding.canonicalPath,
            fileId: observation.binding.fileId,
          }
        : null;
    } catch {
      return null;
    }
  }

  function observedIdentityAliases(
    observed: { readonly canonicalPath: string; readonly fileId: string | null },
    binding: FileBinding,
  ): boolean {
    return observed.fileId !== null && binding.fileId !== null
      ? observed.fileId === binding.fileId
      : observed.canonicalPath === binding.canonicalPath;
  }

  function matchingPathSession(
    target: string,
    candidates: DocumentSession[],
  ): DocumentSession | null {
    for (const session of sessions.values()) {
      if (session.kind !== "molecule" || session.path === null) continue;
      if (path.resolve(session.path) === target) return session;
      if (session.sourceBinding !== null) candidates.push(session);
    }
    return null;
  }

  function openSessionForPath(chosen: string): DocumentSession | null {
    const candidates: DocumentSession[] = [];
    const direct = matchingPathSession(path.resolve(chosen), candidates);
    if (direct !== null) return direct;
    if (candidates.length === 0) return null;
    const observed = observedTargetIdentity(chosen);
    if (observed === null) return null;
    return (
      candidates.find(
        (session) =>
          session.sourceBinding !== null &&
          observedIdentityAliases(observed, session.sourceBinding),
      ) ?? null
    );
  }

  /** The response that hands an already-open session back to the renderer. */
  function reopenedResponse(session: DocumentSession): DocumentOpenSuccess | null {
    // The renderer activates the existing document; this descriptor is only
    // read by a caller that does not have it open, and no history was cached,
    // so an empty history is the honest answer rather than a fabricated one.
    if (session.lastDocument === null) return null;
    return {
      ok: true,
      documentId: session.token,
      formatId: session.formatId,
      document: session.lastDocument,
      history: null,
      savedRevision: session.savedRevision,
      savedHistoryFingerprint: session.savedHistoryFingerprint,
      recovered: false,
      hybridizationPolicy: session.hybridizationPolicy ?? null,
      diagnostics: [],
    };
  }

  /** The focus response for an already-open target path, or null. */
  function reopenedForPath(chosen: string): DocumentOpenSuccess | null {
    const session = openSessionForPath(chosen);
    return session === null ? null : reopenedResponse(session);
  }

  /**
   * The reopened fast path with the drop-only DNA guard. The existing session
   * is left open and unchanged; a drop only refuses to adopt it as a source.
   */
  function reopenedSourceForPath(
    chosen: string,
    requireDna: boolean,
  ): DocumentOpenSuccess | DocumentRefusal | null {
    const reopened = reopenedForPath(chosen);
    if (reopened === null) return null;
    return dnaSourceRefusal(reopened.document, requireDna) ?? reopened;
  }

  /**
   * `requireDna` is the dropped-file path's extra contract: no session is
   * registered unless the file resolves to exactly one DNA record. Every other
   * open path keeps its ordinary behavior.
   */
  async function openPathInternal(
    chosen: string,
    allowGel: boolean,
    requireDna = false,
  ): Promise<DocumentOpenAnyResponse> {
    const reopened = reopenedSourceForPath(chosen, requireDna);
    if (reopened !== null) return reopened;

    const token = ports.ids.documentToken();
    const probed = probeForOpen(chosen, token, requireDna);
    if (!probed.ok) return probed.refusal;
    if (probed.plainText !== null) {
      return openPlainText(chosen, token, probed.plainText, requireDna, probed.binding);
    }

    let repositoryDocumentId = token;
    let hybridizationPolicy: PrimerHybridizationPolicy | null = null;
    if (probed.formatId === DOCUMENT_FORMAT_IDS.opengeneProject) {
      const project = openProjectRecord(chosen, token, probed.bytes, allowGel, probed.binding);
      if (project.kind === "refused") return project.refusal;
      if (project.kind === "gel") return project.response;
      repositoryDocumentId = project.documentId;
      hybridizationPolicy = project.hybridizationPolicy;
    }

    let openedSession: DocumentSession | null = null;
    const repository = buildRepository({
      formatId: probed.formatId,
      targetPath: chosen,
      documentId: repositoryDocumentId,
      writable: true,
      initialBytes: probed.bytes,
      writeBytes: (bytes) => {
        if (openedSession === null) {
          throw new GuardedWriteError(
            "identity-unavailable",
            "The session is not ready to save; refusing to write",
          );
        }
        const authorization = normalSaveAuthorization(openedSession);
        const binding = writeTargetGuarded(chosen, bytes, authorization, {
          discardJournal: true,
          session: openedSession,
        });
        openedSession.sourceBinding = binding;
      },
    });
    const loaded = await repository.load(repositoryDocumentId);
    if (loaded.status !== "loaded") return loadFailure(loaded);
    const document = withFileName(loaded.document, chosen, probed.formatId);
    const history = historyForRenamedDocument(loaded.history, loaded.document, document);
    const prepared = prepareLoadedMolecule(
      { ...loaded, document, history },
      requireDna,
      probed.formatId,
    );
    if (!prepared.ok) return prepared.refusal;
    const session: DocumentSession = {
      token,
      kind: "molecule",
      path: chosen,
      formatId: probed.formatId,
      canonicalDocumentId: document.documentId,
      savedRevision: document.revision,
      savedHistoryFingerprint: historyFingerprint(prepared.history),
      name: document.name,
      repository,
      sourceBinding: probed.binding,
      journalBinding: null,
      journalTargetPath: null,
      lastDocument: document,
      hybridizationPolicy,
    };
    openedSession = session;
    sessions.set(token, session);
    rememberTarget(session);
    notifyOpened(session);

    return {
      ok: true,
      documentId: token,
      formatId: probed.formatId,
      document,
      history: prepared.history,
      savedRevision: session.savedRevision,
      savedHistoryFingerprint: session.savedHistoryFingerprint,
      recovered: false,
      hybridizationPolicy,
      diagnostics: loaded.diagnostics,
    };
  }

  /**
   * Decode just enough of a plain-text candidate to tell bare residues from a
   * file that is really FASTA. Undecodable bytes are not FASTA; the plain-text
   * reader then reports them with its own named refusal.
   */
  function plainTextLooksLikeFasta(bytes: Uint8Array): boolean {
    try {
      return looksLikeFastaText(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      return false;
    }
  }

  /**
   * Open a bare-residue file. Plain text has no writer, so the session is
   * pathless until Save As chooses a molecule format: Save routes to the Save As
   * dialog and autosave has no sibling journal to write. The reader names the
   * document after the chosen file and invents no annotation.
   */
  function openPlainText(
    chosen: string,
    token: string,
    text: string,
    requireDna = false,
    binding: FileBinding | null = null,
  ): DocumentOpenSuccess | DocumentRefusal {
    const parsed = parsePlainTextSequence(text, {
      documentId: token,
      revision: 0,
      name: baseName(chosen),
    });
    if (!parsed.ok) {
      return redactRefusal(
        failure(
          "invalid-file",
          rejectionMessage("The file could not be read as a sequence", parsed.diagnostics),
          parsed.diagnostics,
        ),
        chosen,
      );
    }
    if (requireDna && parsed.value.molecule !== "dna") {
      return failure("unsupported-molecule", DNA_SOURCE_ONLY_MESSAGE);
    }
    const document = parsed.value;
    const session: DocumentSession = {
      token,
      kind: "molecule",
      path: null,
      formatId: DOCUMENT_FORMAT_IDS.plainText,
      canonicalDocumentId: document.documentId,
      savedRevision: null,
      savedHistoryFingerprint: null,
      name: document.name,
      repository: null,
      sourceBinding: binding,
      journalBinding: null,
      journalTargetPath: null,
      lastDocument: document,
    };
    sessions.set(token, session);
    try {
      ports.onOpened?.({
        path: chosen,
        name: session.name,
        formatId: session.formatId,
      });
    } catch {
      // Recording a recent entry is advisory; a failure must not fail the open.
    }
    return {
      ok: true,
      documentId: token,
      formatId: DOCUMENT_FORMAT_IDS.plainText,
      document,
      history: null,
      savedRevision: null,
      savedHistoryFingerprint: null,
      recovered: false,
      diagnostics: parsed.diagnostics,
    };
  }

  /**
   * True when a parsed record carries no meaningful name of its own. `Untitled`
   * is the flat-file parsers' documented fallback, so it is treated exactly like
   * an empty name and replaced by the chosen file's base name.
   */
  function isPlaceholderDocumentName(name: string): boolean {
    const trimmed = name.trim().toLowerCase();
    return trimmed.length === 0 || trimmed === "untitled";
  }

  /** File-name part of a chosen path, which is all a refusal may mention. */
  function baseName(targetPath: string): string {
    const slash = Math.max(targetPath.lastIndexOf("/"), targetPath.lastIndexOf("\\"));
    return slash < 0 ? targetPath : targetPath.slice(slash + 1);
  }

  /**
   * Read one chosen file under the format's byte budget before parsing. The
   * stat and read are both bounded because a file can grow between them.
   */
  function readBoundedFile(
    chosen: string,
    formatId: DocumentFormatId,
  ):
    | { readonly ok: true; readonly bytes: Uint8Array; readonly binding: FileBinding }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    let size: number | null;
    try {
      size = ports.files.statSize(chosen);
    } catch {
      return {
        ok: false,
        refusal: failure("file-unreadable", "The selected file could not be inspected"),
      };
    }
    if (size === null) {
      return {
        ok: false,
        refusal: failure("file-unreadable", "The selected file does not exist"),
      };
    }
    const limit = documentByteLimit(formatId);
    if (size > limit) {
      return {
        ok: false,
        refusal: failure("file-too-large", `The selected file is ${String(size)} bytes`),
      };
    }
    let capture: FileCapture;
    try {
      capture = ports.files.captureFile(chosen);
    } catch {
      return {
        ok: false,
        refusal: failure("file-unreadable", "The selected file could not be read"),
      };
    }
    if (capture.status === "missing") {
      return {
        ok: false,
        refusal: failure("file-unreadable", "The selected file does not exist"),
      };
    }
    if (capture.status === "unreadable") {
      return {
        ok: false,
        refusal: failure("file-unreadable", "The selected file could not be read"),
      };
    }
    if (capture.status === "invalid") {
      return {
        ok: false,
        refusal: failure(
          "invalid-file",
          capture.message ?? "The selected path is not a readable regular file",
        ),
      };
    }
    const bytes = capture.bytes;
    if (bytes.length > limit) {
      return {
        ok: false,
        refusal: failure("file-too-large", `The selected file is ${String(bytes.length)} bytes`),
      };
    }
    return { ok: true, bytes, binding: capture.binding };
  }

  /** The formats whose codecs can hold several records in one file. */
  function isMultiRecordFormat(formatId: DocumentFormatId): boolean {
    return (
      formatId === DOCUMENT_FORMAT_IDS.genbank ||
      formatId === DOCUMENT_FORMAT_IDS.fasta ||
      formatId === DOCUMENT_FORMAT_IDS.embl
    );
  }

  /**
   * The probe an open uses, with the drop-only guard folded in so the caller
   * keeps one bounded read and one decision point. `probeFile` already resolved
   * a FASTA-looking `.txt`, so the count check reuses those same bytes.
   */
  function probeForOpen(chosen: string, documentId: string, requireDna: boolean): FileProbe {
    const probed = probeFile(chosen);
    if (!probed.ok || !requireDna) return probed;
    const refusal = requireSingleDnaRecord(chosen, probed, documentId);
    return refusal === null ? probed : { ok: false, refusal };
  }

  /** A drop has no record chooser: parse once and refuse anything but one record. */
  function requireSingleDnaRecord(
    chosen: string,
    probed: Extract<FileProbe, { readonly ok: true }>,
    documentId: string,
  ): DocumentRefusal | null {
    if (!isMultiRecordFormat(probed.formatId)) return null;
    const parsed = parseMoleculeDocuments(probed.bytes, probed.formatId, {
      documentId,
      revision: 0,
    });
    if (!parsed.ok) {
      return redactRefusal(
        failure(
          "invalid-file",
          rejectionMessage("The dropped file could not be read as molecules", parsed.diagnostics),
          parsed.diagnostics,
        ),
        chosen,
      );
    }
    return singleDnaRecordRefusal(parsed.value, chosen);
  }

  /** One clean DNA record or a named refusal; no path is ever named. */
  function singleDnaRecordRefusal(
    set: MoleculeDocumentSet,
    chosen: string,
  ): DocumentRefusal | null {
    if (
      set.records.length > 1 ||
      set.diagnostics.some((entry) => entry.code.endsWith(".multiple-records"))
    ) {
      return redactRefusal(
        failure("multiple-records", MULTI_RECORD_DROP_MESSAGE, set.diagnostics),
        chosen,
      );
    }
    const firstFailure = set.failures[0];
    if (firstFailure !== undefined || set.records.length !== 1) {
      const diagnostics = firstFailure?.diagnostics ?? set.diagnostics;
      return redactRefusal(
        failure(
          "invalid-file",
          rejectionMessage("The dropped file could not be read as one DNA record", diagnostics),
          diagnostics,
        ),
        chosen,
      );
    }
    if (set.diagnostics.some((entry) => entry.severity === "error")) {
      return redactRefusal(
        failure(
          "invalid-file",
          rejectionMessage("The dropped file could not be read as one DNA record", set.diagnostics),
          set.diagnostics,
        ),
        chosen,
      );
    }
    const record = set.records[0];
    if (record === undefined || record.document.molecule !== "dna") {
      return failure("unsupported-molecule", DNA_SOURCE_ONLY_MESSAGE);
    }
    return null;
  }

  /** The molecule check applied before a drop's session is registered. */
  function dnaSourceRefusal(
    document: MoleculeDocument,
    requireDna: boolean,
  ): DocumentRefusal | null {
    if (!requireDna || document.molecule === "dna") return null;
    return failure("unsupported-molecule", DNA_SOURCE_ONLY_MESSAGE);
  }

  function prepareLoadedMolecule(
    loaded: Extract<LoadResult, { readonly status: "loaded" }>,
    requireDna: boolean,
    formatId: DocumentFormatId,
  ):
    | { readonly ok: true; readonly history: HistoryGraph | null }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    const historyFormat =
      formatId === DOCUMENT_FORMAT_IDS.opengeneProject ||
      formatId === DOCUMENT_FORMAT_IDS.snapgeneDna;
    if (!historyFormat && loaded.history !== null) {
      return {
        ok: false,
        refusal: failure(
          "unsupported-format",
          "History schema v2 is not supported for this format by the desktop renderer",
          loaded.diagnostics,
        ),
      };
    }
    const sourceRefusal = dnaSourceRefusal(loaded.document, requireDna);
    if (sourceRefusal !== null) return { ok: false, refusal: sourceRefusal };
    if (loaded.history !== null) {
      const parsedHistory = parseHistoryGraph(loaded.history);
      if (!parsedHistory.ok) {
        return {
          ok: false,
          refusal: failure(
            "invalid-file",
            "The loaded History graph failed canonical validation",
            parsedHistory.diagnostics,
          ),
        };
      }
    }
    return { ok: true, history: loaded.history };
  }

  type DialogPick =
    | { readonly ok: true; readonly chosen: string }
    | { readonly ok: false; readonly refusal: DocumentRefusal };

  async function pickOpenPath(): Promise<DialogPick> {
    let chosen: string | null;
    try {
      chosen = await ports.dialogs.pickOpenPath();
    } catch (error) {
      return {
        ok: false,
        refusal: failure("file-unreadable", `The open dialog failed: ${describeError(error)}`),
      };
    }
    if (chosen === null) return { ok: false, refusal: failure("cancelled", "Open was cancelled") };
    return { ok: true, chosen };
  }

  /**
   * Resolve the format an inspection reads. A `.txt`/`.seq` file that starts with
   * a FASTA header is a FASTA file in everything but its name. Resolving it here
   * keeps a multi-record file on the chooser path instead of the
   * single-document refusal, and one bounded read serves both the decision and
   * the parse.
   */
  function resolveInspection(
    chosen: string,
    detected: DocumentFormatId,
  ):
    | {
        readonly ok: true;
        readonly formatId: DocumentFormatId;
        readonly bytes: Uint8Array | null;
        readonly binding: FileBinding | null;
      }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    if (detected !== DOCUMENT_FORMAT_IDS.plainText) {
      return { ok: true, formatId: detected, bytes: null, binding: null };
    }
    const read = readBoundedFile(chosen, detected);
    if (!read.ok) return read;
    if (plainTextLooksLikeFasta(read.bytes)) {
      return {
        ok: true,
        formatId: DOCUMENT_FORMAT_IDS.fasta,
        bytes: read.bytes,
        binding: read.binding,
      };
    }
    return { ok: true, formatId: detected, bytes: read.bytes, binding: read.binding };
  }

  function readInspectionBytes(
    chosen: string,
    resolved: {
      readonly formatId: DocumentFormatId;
      readonly bytes: Uint8Array | null;
      readonly binding: FileBinding | null;
    },
  ):
    | { readonly ok: true; readonly bytes: Uint8Array; readonly binding: FileBinding }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    if (resolved.bytes !== null && resolved.binding !== null) {
      return { ok: true, bytes: resolved.bytes, binding: resolved.binding };
    }
    return readBoundedFile(chosen, resolved.formatId);
  }

  /**
   * One clean record is the ordinary open: it keeps its repository, its saved
   * target and its recovery journal. Only a file that really holds several
   * records, or one whose records did not all parse, needs the chooser.
   */
  function needsRecordChooser(set: MoleculeDocumentSet): boolean {
    if (set.diagnostics.some((entry) => entry.severity === "error")) return true;
    if (set.failures.length > 0) return true;
    return set.records.length !== 1;
  }

  /** Keep at most eight inspections; the oldest one is dropped first. */
  function rememberInspection(
    token: string,
    inspection: {
      readonly name: string;
      readonly formatId: DocumentFormatId;
      readonly set: MoleculeDocumentSet;
      readonly binding: FileBinding | null;
    },
  ): void {
    while (inspections.size >= 8) {
      const oldest = inspections.keys().next();
      if (oldest.done === true) break;
      inspections.delete(oldest.value);
    }
    inspections.set(token, inspection);
  }

  function summarizeRecords(set: MoleculeDocumentSet): {
    readonly records: RecordSummary[];
    readonly failures: RecordFailureSummary[];
  } {
    return {
      records: set.records.map((entry) => ({
        index: entry.index,
        name: entry.document.name,
        molecule: entry.document.molecule,
        topology: entry.document.topology,
        strandedness: entry.document.strandedness,
        length: entry.document.residues.length,
        featureCount: entry.document.features.length,
      })),
      failures: set.failures.map((entry) => ({
        index: entry.index,
        code: entry.code,
        message: entry.message,
      })),
    };
  }

  async function inspectRecords(): Promise<InspectRecordsResponse> {
    const picked = await pickOpenPath();
    if (!picked.ok) return picked.refusal;
    const chosen = picked.chosen;
    // File ▸ Open inspects before it opens, and inspection reads the file. An
    // already-open session must win that race: focusing it keeps unsaved work
    // in memory and does not depend on the bytes currently on disk.
    const reopened = reopenedForPath(chosen);
    if (reopened !== null) return reopened;
    const detected = detectDocumentFormat(chosen);
    if (detected === null) {
      return failure("unsupported-format", SUPPORTED_FORMATS_MESSAGE);
    }
    const source = resolveInspection(chosen, detected);
    if (!source.ok) return source.refusal;
    if (!isMultiRecordFormat(source.formatId)) return openPathInternal(chosen, true);
    const read = readInspectionBytes(chosen, source);
    if (!read.ok) return read.refusal;

    const inspectionToken = ports.ids.writeToken();
    const parsed = parseMoleculeDocuments(read.bytes, source.formatId, {
      documentId: inspectionToken,
      revision: 0,
    });
    if (!parsed.ok) {
      return failure(
        "invalid-file",
        rejectionMessage("The file could not be read as molecules", parsed.diagnostics),
        parsed.diagnostics,
      );
    }
    const set = parsed.value;
    if (!needsRecordChooser(set)) return openPathInternal(chosen, true);
    if (set.records.length + set.failures.length > 256) {
      return failure(
        "file-too-large",
        `The file holds ${String(set.records.length + set.failures.length)} records; at most 256 may be inspected`,
        set.diagnostics,
      );
    }

    rememberInspection(inspectionToken, {
      name: baseName(chosen),
      formatId: source.formatId,
      set,
      binding: read.binding,
    });
    const summary = summarizeRecords(set);
    return {
      ok: true,
      kind: "records",
      inspectionId: inspectionToken,
      formatId: source.formatId,
      fileName: baseName(chosen),
      records: summary.records,
      failures: summary.failures,
      diagnostics: set.diagnostics,
    };
  }

  function openRecords(payload: OpenRecordsPayload): OpenRecordsResponse {
    const pending = inspections.get(payload.inspectionId);
    if (pending === undefined) {
      return failure(
        "unknown-document",
        "That record list is no longer available; open the file again",
      );
    }
    inspections.delete(payload.inspectionId);
    const byIndex = new Map(
      pending.set.records.map((entry) => [entry.index, entry.document] as const),
    );
    const opened: DocumentOpenSuccess[] = [];
    const failures: RecordFailureSummary[] = [];
    for (const index of payload.indices) {
      const document = byIndex.get(index);
      if (document === undefined) {
        const parseFailure = pending.set.failures.find((entry) => entry.index === index);
        failures.push(
          parseFailure === undefined
            ? {
                index,
                code: "record-not-found",
                message: `The file has no record at position ${String(index + 1)}`,
              }
            : {
                index,
                code: parseFailure.code,
                message: parseFailure.message,
              },
        );
        continue;
      }
      const token = ports.ids.documentToken();
      const session: DocumentSession = {
        token,
        kind: "molecule",
        // A record inside a multi-record file has no target of its own; writing
        // one back into that file would drop every other record. Save As picks
        // a single-record target instead.
        path: null,
        formatId: pending.formatId,
        canonicalDocumentId: document.documentId,
        savedRevision: null,
        savedHistoryFingerprint: null,
        name: document.name,
        repository: null,
        sourceBinding: pending.binding,
        journalBinding: null,
        journalTargetPath: null,
        lastDocument: document,
      };
      sessions.set(token, session);
      opened.push({
        ok: true,
        documentId: token,
        formatId: pending.formatId,
        document,
        history: null,
        savedRevision: null,
        savedHistoryFingerprint: null,
        recovered: false,
        diagnostics: pending.set.diagnostics,
      });
    }
    return { ok: true, records: opened, failures };
  }

  /** Every open molecule session's last known document, for track targeting. */
  function importTargets(): readonly MoleculeDocument[] {
    const seen = new Set<string>();
    const targets: MoleculeDocument[] = [];
    for (const session of sessions.values()) {
      const document = session.lastDocument;
      if (session.kind !== "molecule" || document === null) continue;
      if (seen.has(document.documentId)) continue;
      seen.add(document.documentId);
      targets.push(document);
    }
    return targets;
  }

  function trackFormatFor(targetPath: string): "gff3" | "bed" | null {
    const lastDot = targetPath.lastIndexOf(".");
    if (lastDot < 0) return null;
    const extension = targetPath.slice(lastDot).toLowerCase();
    if (extension === ".gff3" || extension === ".gff") return "gff3";
    if (extension === ".bed") return "bed";
    return null;
  }

  /** The open molecule session an import targets, or its named refusal. */
  function importTarget(
    documentId: string,
  ):
    | { readonly ok: true; readonly target: MoleculeDocument }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    const session = sessions.get(documentId);
    if (session === undefined || session.kind !== "molecule") {
      return { ok: false, refusal: failure("unknown-document", "Unknown document session") };
    }
    const target = session.lastDocument;
    if (target === null) {
      return {
        ok: false,
        refusal: failure("unknown-document", "The target document is not available yet"),
      };
    }
    if (target.molecule === "protein") {
      return {
        ok: false,
        refusal: failure(
          "unsupported-molecule",
          "Annotation tracks import onto nucleotide documents; this document is a protein",
        ),
      };
    }
    return { ok: true, target };
  }

  async function pickFeatureTrack(): Promise<DialogPick> {
    let chosen: string | null;
    try {
      chosen = await ports.dialogs.pickFeatureTrackPath();
    } catch (error) {
      return {
        ok: false,
        refusal: failure("file-unreadable", `The import dialog failed: ${describeError(error)}`),
      };
    }
    if (chosen === null) {
      return { ok: false, refusal: failure("cancelled", "Feature import was cancelled") };
    }
    return { ok: true, chosen };
  }

  function parseTrack(
    bytes: Uint8Array,
    format: "gff3" | "bed",
  ):
    | {
        readonly ok: true;
        readonly groups: readonly FeatureTrackGroup[];
        readonly diagnostics: readonly Diagnostic[];
      }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    const parsed =
      format === "gff3" ? parseGff3(bytes, importTargets()) : parseBed(bytes, importTargets());
    if (!parsed.ok) {
      return {
        ok: false,
        refusal: failure(
          "invalid-file",
          rejectionMessage("The annotation track could not be read", parsed.diagnostics),
          parsed.diagnostics,
        ),
      };
    }
    return { ok: true, groups: parsed.value, diagnostics: parsed.diagnostics };
  }

  function selectTrackGroups(
    groups: readonly FeatureTrackGroup[],
    target: MoleculeDocument,
  ): {
    readonly selected: readonly FeatureTrackGroup[];
    readonly ignored: readonly { readonly sequenceId: string; readonly count: number }[];
  } {
    return {
      selected: groups.filter((group) => group.documentId === target.documentId),
      ignored: groups
        .filter((group) => group.documentId !== target.documentId)
        .map((group) => ({ sequenceId: group.sequenceId, count: group.features.length })),
    };
  }

  async function importFeatures(payload: ImportFeaturesPayload): Promise<ImportFeaturesResponse> {
    const target = importTarget(payload.documentId);
    if (!target.ok) return target.refusal;
    const picked = await pickFeatureTrack();
    if (!picked.ok) return picked.refusal;
    const chosen = picked.chosen;
    const format = trackFormatFor(chosen);
    if (format === null) {
      return failure(
        "unsupported-format",
        "Only GFF3 (.gff3, .gff) and BED (.bed) annotation tracks can be imported",
      );
    }
    const bounded = readBoundedFile(chosen, DOCUMENT_FORMAT_IDS.genbank);
    if (!bounded.ok) return bounded.refusal;
    if (bounded.bytes.length === 0) {
      return failure("invalid-file", "The annotation track is empty");
    }
    const parsed = parseTrack(bounded.bytes, format);
    if (!parsed.ok) return parsed.refusal;
    const selected = selectTrackGroups(parsed.groups, target.target);
    if (selected.selected.length === 0) {
      return failure(
        "invalid-file",
        `No ${format === "gff3" ? "GFF3" : "BED"} record names the target document ${JSON.stringify(target.target.name)}; the track's sequence ids do not match it`,
        parsed.diagnostics,
      );
    }
    return {
      ok: true,
      fileName: baseName(chosen),
      formatId: format,
      groups: selected.selected.map((group) => ({
        sequenceId: group.sequenceId,
        features: group.features,
      })),
      ignored: selected.ignored,
      diagnostics: parsed.diagnostics,
    };
  }

  async function openPath(chosen: string): Promise<DocumentOpenResponse> {
    const response = await openPathInternal(chosen, false);
    if (response.ok && "kind" in response) {
      return failure(
        "unsupported-format",
        "This project stores a gel analysis document, which the molecule open path does not load; open it from File ▸ Open in the application",
      );
    }
    return response;
  }

  async function openOsPath(chosen: string): Promise<DocumentOpenAnyResponse> {
    if (detectDocumentFormat(chosen) === null) {
      return failure("unsupported-format", SUPPORTED_FORMATS_MESSAGE);
    }
    return openPathInternal(chosen, true);
  }

  /**
   * Read the existing project container at `targetPath`, if any. An unreadable
   * or invalid container is a refusal, never a silent replacement.
   */
  function readExistingProject(
    targetPath: string,
  ):
    | { readonly ok: true; readonly existing: ProjectFile | null }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    const existingBytes = readBytes(targetPath);
    if (existingBytes === null) return { ok: true, existing: null };
    const decoded = readProjectFile(existingBytes);
    if (!decoded.ok) {
      return {
        ok: false,
        refusal: redactRefusal(
          failure(
            "invalid-file",
            "The existing project container is invalid; refusing to overwrite it",
            decoded.diagnostics,
          ),
          targetPath,
        ),
      };
    }
    return { ok: true, existing: decoded.value };
  }

  /** A record already stored under this id must be an older revision of this gel. */
  function checkExistingRecord(
    existing: ProjectFile | null,
    document: GelDocument,
  ): DocumentRefusal | null {
    if (existing === null) return null;
    const current = existing.documents.find(
      (record) => record.document.documentId === document.documentId,
    );
    if (current === undefined) return null;
    if (!isGelDocument(current.document)) {
      return failure(
        "document-id-mismatch",
        "A molecule document already uses this document ID in the project",
      );
    }
    if (document.revision <= current.document.revision) {
      return failure("stale-revision", "The gel revision is not newer than the saved revision");
    }
    return null;
  }

  function commitHybridizationPolicy(
    session: DocumentSession,
    targetPath: string,
    bytes: Uint8Array,
  ):
    | { readonly ok: true; readonly binding: FileBinding }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    try {
      // Reason: this write changes only the project manifest policy. An
      // autosave journal beside the target may hold unsaved document edits, so
      // the manifest write must not discard it.
      const binding = writeTargetGuarded(targetPath, bytes, normalSaveAuthorization(session), {
        discardJournal: false,
        rebindJournal: true,
        session,
      });
      return { ok: true, binding };
    } catch (error) {
      if (error instanceof GuardedWriteError) {
        return {
          ok: false,
          refusal: redactRefusal(guardRefusal("save-failed", error), targetPath),
        };
      }
      return {
        ok: false,
        refusal: redactRefusal(
          failure(
            "save-failed",
            `The hybridization policy could not be written: ${describeError(error)}`,
          ),
          targetPath,
        ),
      };
    }
  }

  /**
   * Replace or clear the active project document's hybridization override.
   *
   * This writes only the project manifest field: it never touches the document
   * entry, its revision, History or save point, so it creates no undo step and
   * no History node. A non-project document is refused by name instead of
   * inventing a sidecar or writing a `.dna` field.
   */
  function setHybridization(payload: DocumentHybridizationPayload): OperationResponse {
    const session = sessions.get(payload.documentId);
    if (session === undefined || session.kind !== "molecule") {
      return failure("unknown-document", "No open molecule document has that id");
    }
    if (session.formatId !== DOCUMENT_FORMAT_IDS.opengeneProject || session.path === null) {
      return failure(
        "unsupported-format",
        "A per-document hybridization policy is stored in an SlapGene project; save this document as a project first",
      );
    }
    const targetPath = session.path;
    const read = readExistingProject(targetPath);
    if (!read.ok) return read.refusal;
    if (read.existing === null) {
      return failure("invalid-file", "The project container is missing; save the document first");
    }
    const next = setProjectDocumentHybridization(
      read.existing,
      session.canonicalDocumentId,
      payload.policy,
    );
    if (!next.ok) {
      return redactRefusal(
        failure(
          "save-failed",
          rejectionMessage(
            "The hybridization policy was rejected by the project",
            next.diagnostics,
          ),
          next.diagnostics,
        ),
        targetPath,
      );
    }
    const clock = { now: () => ports.clock.now() };
    const encoded = writeProjectFile(next.value, clock);
    if (!encoded.ok) {
      return redactRefusal(
        failure(
          "save-failed",
          rejectionMessage("The project container could not be written", encoded.diagnostics),
          encoded.diagnostics,
        ),
        targetPath,
      );
    }
    const committed = commitHybridizationPolicy(session, targetPath, encoded.value);
    if (!committed.ok) return committed.refusal;
    session.sourceBinding = committed.binding;
    session.hybridizationPolicy = payload.policy;
    rememberTarget(session);
    return { ok: true };
  }

  /** Build the project container for a gel and write it durably. */
  function writeGelContainer(
    session: DocumentSession,
    document: GelDocument,
    authorization: TargetAuthorization,
  ): GelDocumentSaveResponse {
    if (session.path === null) {
      return failure("save-failed", "The gel has no save location yet");
    }
    const targetPath = session.path;
    const read = readExistingProject(targetPath);
    if (!read.ok) return read.refusal;
    const existing = read.existing;
    const recordRefusal = checkExistingRecord(existing, document);
    if (recordRefusal !== null) return recordRefusal;

    const clock = { now: () => ports.clock.now() };
    const projectId = existing?.manifest.projectId ?? "opengene-project";
    const upserted = upsertProjectDocument(existing, { document }, projectId, clock);
    if (!upserted.ok) {
      return redactRefusal(
        failure(
          "save-failed",
          rejectionMessage("The gel was rejected by the project container", upserted.diagnostics),
          upserted.diagnostics,
        ),
        targetPath,
      );
    }
    const encoded = writeProjectFile(upserted.value, clock);
    if (!encoded.ok) {
      return redactRefusal(
        failure(
          "save-failed",
          rejectionMessage("The project container could not be written", encoded.diagnostics),
          encoded.diagnostics,
        ),
        targetPath,
      );
    }
    let binding: FileBinding;
    try {
      binding = writeTargetGuarded(targetPath, encoded.value, authorization, {
        discardJournal: true,
        session,
      });
    } catch (error) {
      if (error instanceof GuardedWriteError) {
        return redactRefusal(guardRefusal("save-failed", error), targetPath);
      }
      return redactRefusal(
        failure("save-failed", `The gel could not be written: ${describeError(error)}`),
        targetPath,
      );
    }
    session.sourceBinding = binding;
    session.savedRevision = document.revision;
    session.name = document.name;
    return {
      ok: true,
      documentId: session.token,
      formatId: session.formatId,
      revision: document.revision,
      savedRevision: document.revision,
      savedAt: ports.clock.now(),
      diagnostics: encoded.diagnostics,
    };
  }

  function saveGelToSession(
    session: DocumentSession,
    payload: SaveGelDocumentPayload,
  ): GelDocumentSaveResponse {
    if (session.kind !== "gel") {
      return failure("document-id-mismatch", "This session is not a gel document");
    }
    if (payload.document.documentId !== session.canonicalDocumentId) {
      return failure("document-id-mismatch", "document.documentId does not belong to this session");
    }
    if (session.path === null) {
      return failure("save-failed", "The gel has no save location yet");
    }
    let authorization: TargetAuthorization;
    try {
      authorization = normalSaveAuthorization(session);
    } catch (error) {
      if (error instanceof GuardedWriteError) {
        return redactRefusal(guardRefusal("save-failed", error), session.path);
      }
      return failure("save-failed", "The gel could not be authorized for writing");
    }
    return writeGelContainer(session, payload.document, authorization);
  }

  async function saveGelAsSession(
    session: DocumentSession,
    payload: SaveGelDocumentPayload,
  ): Promise<GelDocumentSaveResponse> {
    if (session.kind !== "gel") {
      return failure("document-id-mismatch", "This session is not a gel document");
    }
    if (payload.document.documentId !== session.canonicalDocumentId) {
      return failure("document-id-mismatch", "document.documentId does not belong to this session");
    }
    const suggestedName = `${payload.document.name.replace(/[^A-Za-z0-9._-]+/gu, "_")}.sdna`;
    const selectionEpoch = currentWriteEpoch();
    let chosen: string | null;
    try {
      chosen = await ports.dialogs.pickSavePath(suggestedName);
    } catch (error) {
      return failure(
        "save-failed",
        `The save dialog failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (chosen === null) return failure("cancelled", "Save As was cancelled");
    const lowered = chosen.toLowerCase();
    if (lowered.endsWith(".gel")) {
      return failure(
        "unsupported-format",
        "Standalone .gel files are not a format: a gel is an analysis document stored inside an .sdna project container. Choose an .sdna path instead.",
      );
    }
    if (!lowered.endsWith(".sdna")) {
      return failure(
        "format-mismatch",
        "A gel is stored inside an .sdna project container; choose a path ending in .sdna",
      );
    }
    const authorized = authorizeDialogTarget(ports.files, chosen, "save-as", [], {
      selectionEpoch,
    });
    if (!authorized.ok) {
      return redactRefusal(guardRefusal("save-failed", authorized.error), chosen);
    }
    const previousPath = session.path;
    const previousFormat = session.formatId;
    session.path = chosen;
    session.formatId = DOCUMENT_FORMAT_IDS.opengeneProject;
    const result = writeGelContainer(session, payload.document, authorized.authorization);
    if (!result.ok) {
      session.path = previousPath;
      session.formatId = previousFormat;
      return result;
    }
    return result;
  }

  async function pickSavePath(suggestedName: string): Promise<DialogPick> {
    let chosen: string | null;
    try {
      chosen = await ports.dialogs.pickSavePath(suggestedName);
    } catch (error) {
      return {
        ok: false,
        refusal: failure("save-failed", `The save dialog failed: ${describeError(error)}`),
      };
    }
    if (chosen === null) {
      return { ok: false, refusal: failure("cancelled", "Save As was cancelled") };
    }
    return { ok: true, chosen };
  }

  /**
   * A plain-text session has no writable format of its own, so the saved copy
   * suggests a writer that supports the document's molecule (DNA to .dna, RNA
   * to EMBL, protein to FASTA) and drops the `.txt`/`.seq` suffix.
   */
  function saveAsSuggestion(
    session: DocumentSession,
    document: MoleculeDocument,
  ): { readonly base: string; readonly formatId: DocumentFormatId } {
    if (session.formatId !== DOCUMENT_FORMAT_IDS.plainText) {
      return { base: document.name, formatId: session.formatId };
    }
    const formatId =
      document.molecule === "protein"
        ? DOCUMENT_FORMAT_IDS.fasta
        : NEW_DOCUMENT_FORMATS[document.molecule];
    return { base: document.name.replace(/\.(?:txt|seq)$/iu, ""), formatId };
  }

  function suggestedSaveName(base: string, formatId: DocumentFormatId): string {
    return `${base.replace(/[^A-Za-z0-9._-]+/gu, "_")}${documentExtension(formatId)}`;
  }

  /** A Save As target must be a molecule format the service can write. */
  function checkSaveTarget(
    chosen: string,
  ):
    | { readonly ok: true; readonly formatId: DocumentFormatId }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    const formatId = detectDocumentFormat(chosen);
    if (formatId === null) {
      return {
        ok: false,
        refusal: failure("unsupported-format", SUPPORTED_FORMATS_MESSAGE),
      };
    }
    if (formatId === DOCUMENT_FORMAT_IDS.plainText) {
      return {
        ok: false,
        refusal: failure(
          "unsupported-format",
          "Plain text is not a molecule format, so a saved copy would lose every annotation; choose .dna, .gb, .embl, .fasta, .fastq or .sdna",
        ),
      };
    }
    let existingSize: number | null;
    try {
      existingSize = ports.files.statSize(chosen);
    } catch {
      return {
        ok: false,
        refusal: failure("save-failed", "The target file could not be inspected"),
      };
    }
    if (existingSize !== null && existingSize > documentByteLimit(formatId)) {
      return {
        ok: false,
        refusal: failure("file-too-large", `The target file is ${String(existingSize)} bytes`),
      };
    }
    return { ok: true, formatId };
  }

  function retirePreviousJournal(
    session: DocumentSession,
    previousTarget: string | null,
    chosen: string,
  ): void {
    if (previousTarget === null) return;
    discardOwnedJournal(session, previousTarget);
    const stillOwned =
      session.journalTargetPath === previousTarget && session.journalBinding !== null;
    if (previousTarget !== chosen && !stillOwned) forgetTarget(previousTarget);
  }

  /**
   * Save As for a session that has no target yet, or a new one. The chosen path
   * decides the format; a pathless session becomes a normal saved session when
   * the write succeeds, and stays pathless when the dialog is cancelled or the
   * write fails.
   */
  async function saveAsSession(
    session: DocumentSession,
    payload: DocumentSavePayload,
  ): Promise<DocumentSaveResponse> {
    const suggestion = saveAsSuggestion(session, payload.document);
    const selectionEpoch = currentWriteEpoch();
    const picked = await pickSavePath(suggestedSaveName(suggestion.base, suggestion.formatId));
    if (!picked.ok) return picked.refusal;
    const chosen = picked.chosen;
    const target = checkSaveTarget(chosen);
    if (!target.ok) return target.refusal;

    const authorized = authorizeDialogTarget(ports.files, chosen, "save-as", [], {
      selectionEpoch,
    });
    if (!authorized.ok) {
      return redactRefusal(guardRefusal("save-failed", authorized.error), chosen);
    }
    const sourceHistoryRefusal = preflightSourceHistoryRefusal(
      target.formatId,
      payload.document,
      payload.history,
      "save",
      chosen,
    );
    if (sourceHistoryRefusal !== null) return sourceHistoryRefusal;
    const targetHistoryRefusal = preflightTargetHistoryRefusal(chosen, target.formatId, "save");
    if (targetHistoryRefusal !== null) return targetHistoryRefusal;
    const committed: { binding: FileBinding | null } = { binding: null };
    const repository = buildRepository({
      formatId: target.formatId,
      targetPath: chosen,
      documentId: payload.document.documentId,
      writable: true,
      writeBytes: (bytes) => {
        // The first write is the Save As action authorized against the dialog
        // selection. Once it succeeds, later normal saves reuse this bound
        // repository only against the refreshed session source binding.
        const authorization =
          committed.binding === null ? authorized.authorization : normalSaveAuthorization(session);
        const binding = writeTargetGuarded(chosen, bytes, authorization, {
          discardJournal: true,
          session,
        });
        committed.binding = binding;
        session.sourceBinding = binding;
      },
    });
    const previousTarget = session.path;
    const previousFormat = session.formatId;
    const previousRepository = session.repository;
    session.path = chosen;
    session.formatId = target.formatId;
    session.repository = repository;
    const result = await saveToSession(session, payload, repository, committed);
    if (!result.ok) {
      session.path = previousTarget;
      session.formatId = previousFormat;
      session.repository = previousRepository;
      return result;
    }
    retirePreviousJournal(session, previousTarget, chosen);
    return result;
  }

  /** Assemble the canonical candidate from the renderer's new-document description. */
  function draftMoleculeDocument(
    payload: CreateDocumentPayload,
    documentId: string,
  ): MoleculeDocument {
    return moleculeDocumentFromDraft({
      documentId,
      name: payload.name,
      molecule: payload.molecule,
      topology: payload.topology,
      residues: payload.residues,
      ...(payload.features === undefined ? {} : { features: payload.features }),
      ...(payload.primers === undefined ? {} : { primers: payload.primers }),
      ...(payload.translations === undefined ? {} : { translations: payload.translations }),
      ...(payload.provenance === undefined ? {} : { provenance: payload.provenance }),
    });
  }

  /**
   * A workflow-created product names its own creation event; everything else
   * keeps the core root event (`Initial`, no parameters).
   */
  function creationGraph(
    payload: CreateDocumentPayload,
    document: MoleculeDocument,
    now: Timestamp,
  ): HistoryGraph | null {
    if (payload.creation === undefined) return null;
    const roots = createRootHistory(document, {
      now: () => now,
      nextId: (prefix) => `${prefix}_${ports.ids.documentToken()}`,
      author: "SlapGene",
    });
    const root = roots.events[0];
    if (root === undefined) return null;
    return {
      ...roots,
      events: [
        {
          ...root,
          operation: {
            ...root.operation,
            label: payload.creation.label,
            parameters: payload.creation.parameters,
          },
        },
      ],
    };
  }

  /**
   * A provenance record that also asks for a History node is appended under the
   * creation event, which is how the Gibson PCR root and its assembly child stay
   * one chain.
   */
  function createHistory(
    payload: CreateDocumentPayload,
    document: MoleculeDocument,
    now: Timestamp,
  ): HistoryGraph | null {
    const creation = creationGraph(payload, document, now);
    if (creation === null) {
      if (payload.provenance === undefined) return null;
      return createdDocumentHistory(document, payload.provenance, now);
    }
    if (payload.provenance === undefined || payload.provenance.length === 0) return creation;
    // Refusing the append keeps the valid single-node creation graph rather than
    // returning a half-built chain.
    return appendCreatedHistory(creation, document, payload.provenance, now) ?? creation;
  }

  /**
   * Register a session for a document that was typed in the renderer.
   *
   * The payload is a description, not a document: the canonical document is
   * assembled from it and validated by core before any session exists, so a
   * refused create leaves no session, no recovery entry and no file. Nothing
   * here reads or writes a path; the session simply has none yet.
   */
  async function create(payload: CreateDocumentPayload): Promise<DocumentCreateResponse> {
    if (payload.molecule === "protein") {
      return failure(
        "unsupported-molecule",
        "A new protein document is not part of this slice; only DNA and RNA documents can be created",
      );
    }
    const formatId = NEW_DOCUMENT_FORMATS[payload.molecule];
    const candidate = draftMoleculeDocument(payload, ports.ids.documentToken());
    const parsed = parseMoleculeDocument(candidate);
    if (!parsed.ok) {
      return failure(
        "invalid-document",
        refusedDocumentMessage("The new document", parsed.diagnostics),
        parsed.diagnostics,
      );
    }

    const token = ports.ids.documentToken();
    const session: DocumentSession = {
      token,
      kind: "molecule",
      path: null,
      formatId,
      canonicalDocumentId: parsed.value.documentId,
      savedRevision: null,
      savedHistoryFingerprint: null,
      name: parsed.value.name,
      repository: null,
      sourceBinding: null,
      journalBinding: null,
      journalTargetPath: null,
      lastDocument: parsed.value,
    };
    const history = createHistory(payload, parsed.value, ports.clock.now());

    sessions.set(token, session);
    // The recovery index names saved targets only; a new document has none, so
    // it is intentionally not remembered until a save chooses a path.

    return {
      ok: true,
      documentId: token,
      formatId,
      document: parsed.value,
      // Two creation-history seams coexist at this tip: an explicit
      // `creation` node (delete fragment, and the shape G07-G10 should reuse)
      // and a node derived from the science's provenance detail (PCR). When
      // both are present the creation node is the root and the provenance node
      // is appended under it. Collapsing them into one frozen
      // ProductDocumentCreation contract is a G18 item.
      history,
      savedRevision: null,
      savedHistoryFingerprint: null,
      recovered: false,
      diagnostics: [],
    };
  }

  /**
   * Register a pathless session for one independent recovered ancestor. No
   * target path is read or remembered and no recovery journal is bound: the
   * session starts dirty with no saved revision. The v2 History is validated
   * against the document with the same contract a save request uses.
   */
  async function registerRecoveredAncestor(
    payload: RegisterRecoveredAncestorPayload,
  ): Promise<DocumentOpenResponse> {
    const parsedDocument = parseMoleculeDocument(payload.document);
    if (!parsedDocument.ok) {
      return failure(
        "invalid-document",
        "The recovered document failed canonical validation",
        parsedDocument.diagnostics,
      );
    }
    const parsedHistory = parseHistoryGraph(payload.history);
    if (!parsedHistory.ok) {
      return failure(
        "invalid-document",
        "The recovered History failed canonical validation",
        parsedHistory.diagnostics,
      );
    }
    const validated = parseSaveRequest({
      schemaVersion: SCHEMA_VERSION,
      baseRevision: parsedDocument.value.revision,
      document: parsedDocument.value,
      history: parsedHistory.value,
    });
    if (!validated.ok) {
      return failure(
        "invalid-document",
        "The recovered ancestor is not a consistent document and History pair",
        validated.diagnostics,
      );
    }
    const sanitizeHistory = (candidate: HistoryGraph | null): HistoryGraph | null => {
      if (candidate === null) return null;
      let changed = false;
      const states = candidate.states.map((state) => {
        if (state.kind !== "snapshot" || state.availability !== "available") return state;
        const sanitized = withoutActiveDocumentMetadata(state.document);
        if (sanitized === state.document) return state;
        changed = true;
        return { ...state, document: sanitized };
      });
      return changed ? { ...candidate, states } : candidate;
    };
    const sanitizedDocument = withoutActiveDocumentMetadata(validated.value.document);
    const sanitizedHistory = sanitizeHistory(validated.value.history);
    const sanitized = parseSaveRequest({
      schemaVersion: SCHEMA_VERSION,
      baseRevision: sanitizedDocument.revision,
      document: sanitizedDocument,
      history: sanitizedHistory,
    });
    if (!sanitized.ok) {
      return failure(
        "invalid-document",
        "The recovered ancestor is not a consistent document and History pair",
        sanitized.diagnostics,
      );
    }
    const document = sanitized.value.document;
    if (document.molecule === "protein") {
      return failure(
        "unsupported-molecule",
        "Only DNA and RNA ancestors can be recovered into an editable tab",
      );
    }
    const history = sanitized.value.history;
    if (history === null) {
      return failure(
        "invalid-document",
        "A recovered ancestor session requires its validated History graph",
      );
    }
    const formatId = NEW_DOCUMENT_FORMATS[document.molecule];
    const token = ports.ids.documentToken();
    const session: DocumentSession = {
      token,
      kind: "molecule",
      path: null,
      formatId,
      canonicalDocumentId: document.documentId,
      savedRevision: null,
      savedHistoryFingerprint: null,
      name: document.name,
      repository: null,
      sourceBinding: null,
      journalBinding: null,
      journalTargetPath: null,
      lastDocument: document,
    };
    sessions.set(token, session);
    return {
      ok: true,
      documentId: token,
      formatId,
      document,
      history,
      savedRevision: null,
      savedHistoryFingerprint: null,
      recovered: false,
      diagnostics: [],
    };
  }

  /**
   * Register a gel analysis document. The renderer supplies the lanes it
   * snapshotted from open documents; the canonical document, its ID and its
   * revision 0 are minted here and validated by core before a session exists.
   */
  async function createGel(payload: CreateGelDocumentPayload): Promise<GelDocumentCreateResponse> {
    const candidate = gelDocumentFromDraft({
      documentId: ports.ids.documentToken(),
      name: payload.name,
      lanes: payload.lanes,
      markerLadderId: payload.markerLadderId,
      agarosePercent: payload.agarosePercent,
      buffer: payload.buffer,
    });
    const parsed = parseGelDocument(candidate);
    if (!parsed.ok) {
      const primary = parsed.diagnostics.find((entry) => entry.severity === "error");
      return failure(
        "invalid-document",
        primary === undefined
          ? "The gel was refused by the document schema"
          : `The gel was refused: ${primary.message}`,
        parsed.diagnostics,
      );
    }
    const token = ports.ids.documentToken();
    const session: DocumentSession = {
      token,
      kind: "gel",
      path: null,
      formatId: DOCUMENT_FORMAT_IDS.opengeneProject,
      canonicalDocumentId: parsed.value.documentId,
      savedRevision: null,
      savedHistoryFingerprint: null,
      name: parsed.value.name,
      repository: null,
      sourceBinding: null,
      journalBinding: null,
      journalTargetPath: null,
      lastDocument: null,
    };
    sessions.set(token, session);
    return {
      ok: true,
      documentId: token,
      formatId: session.formatId,
      document: parsed.value,
      savedRevision: null,
      diagnostics: [],
    };
  }

  /** The open molecule session a save/export/autosave names, or its refusal. */
  function moleculeSession(
    documentId: string,
    onGel: { readonly code: Parameters<typeof failure>[0]; readonly message: string },
  ):
    | { readonly ok: true; readonly session: DocumentSession }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    const session = sessions.get(documentId);
    if (session === undefined) {
      return { ok: false, refusal: failure("unknown-document", "Unknown document session") };
    }
    if (session.kind === "gel") return { ok: false, refusal: failure(onGel.code, onGel.message) };
    return { ok: true, session };
  }

  async function pickExportPath(
    suggestedName: string,
    formatId: DocumentFormatId,
  ): Promise<DialogPick> {
    let chosen: string | null;
    try {
      chosen = await ports.dialogs.pickSavePath(suggestedName);
    } catch (error) {
      return {
        ok: false,
        refusal: failure("export-failed", `The export dialog failed: ${describeError(error)}`),
      };
    }
    if (chosen === null) {
      return { ok: false, refusal: failure("cancelled", "Export was cancelled") };
    }
    if (!pathMatchesFormat(chosen, formatId)) {
      return {
        ok: false,
        refusal: failure(
          "format-mismatch",
          `The chosen path does not use the ${documentExtension(formatId)} extension`,
        ),
      };
    }
    return { ok: true, chosen };
  }

  /** Refuse an overwrite larger than the format's own byte budget. */
  function checkTargetSize(chosen: string, formatId: DocumentFormatId): DocumentRefusal | null {
    let existingSize: number | null;
    try {
      existingSize = ports.files.statSize(chosen);
    } catch {
      return failure("export-failed", "The target file could not be inspected");
    }
    if (existingSize !== null && existingSize > documentByteLimit(formatId)) {
      return failure("file-too-large", `The target file is ${String(existingSize)} bytes`);
    }
    return null;
  }

  /** The enablement gate both export and autosave apply before any dialog. */
  function exportFormatRefusal(formatId: DocumentFormatId): DocumentRefusal | null {
    if (!isKnownFormat(formatId)) {
      return failure("unsupported-format", "The requested export format is not supported");
    }
    if (formatId === DOCUMENT_FORMAT_IDS.plainText) {
      return failure(
        "unsupported-format",
        "Plain text is import-only: there is no plain-text writer, so the export is refused instead of writing a lossy file",
      );
    }
    return null;
  }

  function unchangedAutosave(
    session: DocumentSession,
    payload: DocumentSavePayload,
    savedRevision: number,
  ): DocumentAutosaveSuccess {
    return {
      ok: true,
      documentId: session.token,
      journaled: false,
      revision: payload.document.revision,
      baseRevision: savedRevision,
      reason: "no-changes",
    };
  }

  function sameSavedHistory(session: DocumentSession, history: HistoryGraph | null): boolean {
    try {
      return historyFingerprint(history) === session.savedHistoryFingerprint;
    } catch {
      return false;
    }
  }

  function journalWritten(
    session: DocumentSession,
    payload: DocumentSavePayload,
    savedRevision: number,
  ): DocumentAutosaveSuccess {
    return {
      ok: true,
      documentId: session.token,
      journaled: true,
      revision: payload.document.revision,
      baseRevision: savedRevision,
      reason: "journal-written",
    };
  }

  /** Write the journal through the shared guarded boundary, preserving work on refusal. */
  function writeJournal(session: DocumentSession, bytes: Uint8Array): DocumentRefusal | null {
    if (session.path === null) {
      return failure("autosave-failed", "The document has no saved target for a journal");
    }
    const journalPath = journalPathFor(session.path);
    const forbidden = session.sourceBinding === null ? [] : [session.sourceBinding];
    let authorization: TargetAuthorization;
    if (session.journalTargetPath === session.path && session.journalBinding !== null) {
      authorization = authorizeSessionTarget(
        journalPath,
        session.journalBinding,
        "recovery",
        forbidden,
      );
    } else {
      const authorized = authorizeNewTarget(ports.files, journalPath, "recovery", forbidden);
      if (!authorized.ok) {
        return redactRefusal(guardRefusal("autosave-failed", authorized.error), journalPath);
      }
      authorization = authorized.authorization;
    }
    const written = writeGuardedDurably(ports.files, authorization, bytes);
    if (!written.ok) {
      return redactRefusal(guardRefusal("autosave-failed", written.error), journalPath);
    }
    session.journalBinding = written.binding;
    session.journalTargetPath = session.path;
    return null;
  }

  function phaseText(stage: "before" | "after", before: string, after: string): string {
    return stage === "before" ? before : after;
  }

  function presentTargetRefusal(
    observed: Extract<
      ReturnType<DocumentFilePort["observeTarget"]>,
      { readonly status: "present" }
    >,
    targetBinding: FileBinding,
    stage: "before" | "after",
  ): DocumentRefusal | null {
    if (fileBindingsEqual(observed.binding, targetBinding)) return null;
    const message = phaseText(
      stage,
      "The saved target changed since it was opened; no recovery journal was written",
      "The saved target changed while the recovery journal was being written; the journal was not confirmed",
    );
    return failure("autosave-failed", message, [diagnostic("write.target-changed", "$", message)]);
  }

  function unreadableTargetRefusal(
    status: "unreadable" | "invalid",
    stage: "before" | "after",
  ): DocumentRefusal {
    const suffix = phaseText(
      stage,
      "before writing a recovery journal",
      "while confirming the recovery journal",
    );
    if (status === "unreadable") {
      const message = `The saved target could not be inspected ${suffix}`;
      return failure("autosave-failed", message, [
        diagnostic("write.target-unreadable", "$", message),
      ]);
    }
    const message = `The saved target is not a readable regular file ${suffix}`;
    return failure("autosave-failed", message, [diagnostic("write.target-invalid", "$", message)]);
  }

  /**
   * Revalidate the session's exact saved-target binding against the file on
   * disk before and after the guarded journal write. A missing target remains
   * recoverable under the existing missing-target policy; a present target with
   * different bytes or identity refuses before any journal is created. This is
   * a Main-process check around a synchronous guarded write, not a global CAS:
   * an external process can still race after the final observation.
   */
  function savedTargetBindingRefusal(
    session: DocumentSession,
    targetBinding: FileBinding,
    stage: "before" | "after",
  ): DocumentRefusal | null {
    if (session.path === null) {
      return failure("autosave-failed", "The document has no saved target for a journal");
    }
    let observed: ReturnType<DocumentFilePort["observeTarget"]>;
    try {
      observed = ports.files.observeTarget(session.path);
    } catch {
      return unreadableTargetRefusal("unreadable", stage);
    }
    if (observed.status === "absent") return null;
    if (observed.status === "present") {
      return presentTargetRefusal(observed, targetBinding, stage);
    }
    return unreadableTargetRefusal(observed.status, stage);
  }

  /** What one index entry contributes to the recovery list and to the kept index. */
  interface RecoveryInspection {
    /** False once the journal is gone or outgrew the limit. */
    readonly keep: boolean;
    readonly listed: RecoveryEntry | null;
  }

  /** The journal's own format when this build knows it, else the indexed one. */
  function recoveryFormatId(
    entry: RecoveryIndexEntry,
    payload: RecoveryJournalPayload | null,
  ): DocumentFormatId {
    if (payload === null) return entry.formatId;
    return isKnownFormat(payload.formatId) ? payload.formatId : entry.formatId;
  }

  function recoverySummary(
    entry: RecoveryIndexEntry,
    payload: RecoveryJournalPayload | null,
    saved: RecoverySavedState | null,
    decision: ReturnType<typeof decideRecovery>,
  ): RecoveryEntry {
    return {
      recoveryId: entry.recoveryId,
      documentName: payload === null ? "Unreadable journal" : payload.document.name,
      formatId: recoveryFormatId(entry, payload),
      journalRevision: payload === null ? 0 : payload.revision,
      savedRevision: saved === null ? null : saved.revision,
      createdAt: payload === null ? "" : payload.createdAt,
      action: decision.action,
      reason: decision.reason,
    };
  }

  async function inspectRecoveryEntry(entry: RecoveryIndexEntry): Promise<RecoveryInspection> {
    const journalPath = journalPathFor(entry.targetPath);
    let size: number | null;
    try {
      size = ports.files.statSize(journalPath);
    } catch {
      // An unreadable journal directory is not evidence that the journal is
      // gone: keep the index entry so a later attempt can still recover it.
      return { keep: true, listed: null };
    }
    if (size === null || size > RECOVERY_JOURNAL_LIMITS.maxJournalBytes) {
      return { keep: false, listed: null };
    }
    const journalBytes = readBytes(journalPath);
    if (journalBytes === null) return { keep: false, listed: null };
    const decoded = decodeRecoveryJournal(journalBytes);
    const savedRead = await readSavedState(entry);
    const decision = decideRecovery({
      journalBytes,
      saved: savedRead.saved,
      target: savedRead.state,
    });
    const payload = decoded.ok ? decoded.value.payload : null;
    return {
      keep: true,
      listed: recoverySummary(entry, payload, savedRead.saved, decision),
    };
  }

  interface CapturedRecoveryJournal {
    readonly ok: true;
    readonly bytes: Uint8Array;
    readonly binding: FileBinding;
  }

  type RecoveryJournalCapture =
    | CapturedRecoveryJournal
    | { readonly ok: false; readonly missing: boolean; readonly refusal: DocumentRefusal };

  /** Bound the journal before reading it and capture the bytes' exact identity. */
  function captureRecoveryJournal(entry: RecoveryIndexEntry): RecoveryJournalCapture {
    const journalPath = journalPathFor(entry.targetPath);
    let size: number | null;
    try {
      size = ports.files.statSize(journalPath);
    } catch {
      return {
        ok: false,
        missing: false,
        refusal: failure("recovery-failed", "The recovery journal could not be inspected"),
      };
    }
    if (size === null) {
      return {
        ok: false,
        missing: true,
        refusal: failure("recovery-failed", "The recovery journal no longer exists"),
      };
    }
    if (size > RECOVERY_JOURNAL_LIMITS.maxJournalBytes) {
      return {
        ok: false,
        missing: false,
        refusal: failure("file-too-large", `The recovery journal is ${String(size)} bytes`),
      };
    }
    let captured: FileCapture;
    try {
      captured = ports.files.captureFile(journalPath);
    } catch {
      return {
        ok: false,
        missing: false,
        refusal: failure("recovery-failed", "The recovery journal could not be inspected"),
      };
    }
    if (captured.status === "missing") {
      return {
        ok: false,
        missing: true,
        refusal: failure("recovery-failed", "The recovery journal no longer exists"),
      };
    }
    if (captured.status === "unreadable") {
      return {
        ok: false,
        missing: false,
        refusal: failure("recovery-failed", "The recovery journal could not be read"),
      };
    }
    if (captured.status === "invalid") {
      return {
        ok: false,
        missing: false,
        refusal: failure("recovery-failed", "The recovery journal is not a readable file"),
      };
    }
    if (captured.bytes.length > RECOVERY_JOURNAL_LIMITS.maxJournalBytes) {
      return {
        ok: false,
        missing: false,
        refusal: failure(
          "file-too-large",
          `The recovery journal is ${String(captured.bytes.length)} bytes`,
        ),
      };
    }
    return { ok: true, bytes: captured.bytes, binding: captured.binding };
  }

  /** The bounded journal read and decode both recovery paths share. */
  function readRecoveryJournal(entry: RecoveryIndexEntry):
    | {
        readonly ok: true;
        readonly bytes: Uint8Array;
        readonly binding: FileBinding;
        readonly journal: RecoveryJournalPayload & { readonly formatId: DocumentFormatId };
      }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    const captured = captureRecoveryJournal(entry);
    if (!captured.ok) {
      return { ok: false, refusal: captured.refusal };
    }
    const bytes = captured.bytes;
    const decoded = decodeRecoveryJournal(bytes);
    if (!decoded.ok) {
      return {
        ok: false,
        refusal: failure("recovery-failed", "The recovery journal is invalid", decoded.diagnostics),
      };
    }
    const journal = decoded.value.payload;
    if (!isKnownFormat(journal.formatId)) {
      return {
        ok: false,
        refusal: failure("recovery-failed", "The recovery journal names an unsupported format"),
      };
    }
    return {
      ok: true,
      bytes,
      binding: captured.binding,
      journal: { ...journal, formatId: journal.formatId },
    };
  }

  /** Encode and write the journal, rechecking the observed target after commit. */
  function writeAutosaveJournal(
    session: DocumentSession,
    payload: DocumentSavePayload,
    savedRevision: number,
    targetBinding: FileBinding,
  ): DocumentRefusal | null {
    const journalPayload: RecoveryJournalPayload = {
      documentId: session.canonicalDocumentId,
      baseRevision: savedRevision,
      revision: payload.document.revision,
      formatId: session.formatId,
      createdAt: ports.clock.now(),
      document: payload.document,
      history: payload.history,
      targetBinding,
    };
    const encoded = encodeRecoveryJournal(journalPayload);
    if (!encoded.ok) {
      return failure(
        "invalid-document",
        "The document could not be journaled",
        encoded.diagnostics,
      );
    }
    const writeRefusal = writeJournal(session, encoded.value);
    if (writeRefusal !== null) return writeRefusal;
    const postflightRefusal = savedTargetBindingRefusal(session, targetBinding, "after");
    if (postflightRefusal === null) return null;
    if (session.path !== null) discardOwnedJournal(session, session.path);
    return postflightRefusal;
  }

  function autosaveSession(
    documentId: string,
    payload: DocumentSavePayload,
  ):
    | { readonly ok: true; readonly session: DocumentSession }
    | { readonly ok: false; readonly refusal: DocumentRefusal } {
    const target = moleculeSession(documentId, {
      code: "autosave-failed",
      message:
        "Gel documents are written by Save or Save As only; no recovery journal is kept for them",
    });
    if (!target.ok) return target;
    const identity = assertSessionPayloadIdentity(target.session, payload);
    if (identity !== null) return { ok: false, refusal: identity };
    if (target.session.path === null) {
      return {
        ok: false,
        refusal: failure(
          "autosave-failed",
          "The new document has no save location yet, so there is no journal to write; save it first",
        ),
      };
    }
    return { ok: true, session: target.session };
  }

  function discardBoundJournal(
    entry: RecoveryIndexEntry,
    expectedBinding: FileBinding,
  ): OperationResponse | null {
    const journalPath = journalPathFor(entry.targetPath);
    const observed = ports.files.observeTarget(journalPath);
    if (observed.status !== "present" || !fileBindingsEqual(observed.binding, expectedBinding)) {
      return failure(
        "recovery-failed",
        "The recovery journal changed before it could be discarded; it is preserved",
      );
    }
    const planned = planDurableWrite(entry.targetPath, ports.ids.writeToken());
    if (!planned.ok) {
      return failure("recovery-failed", "Could not plan the journal discard");
    }
    const plan = planned.value;
    try {
      executeJournalDiscard(ports.files, plan);
    } catch (error) {
      let journalStillPresent: boolean;
      try {
        journalStillPresent = ports.files.statSize(plan.journalPath) !== null;
      } catch {
        journalStillPresent = true;
      }
      if (journalStillPresent) {
        return redactRefusal(
          failure(
            "recovery-failed",
            `The journal could not be removed: ${error instanceof Error ? error.message : String(error)}`,
          ),
          entry.targetPath,
        );
      }
    }
    return null;
  }

  return {
    async create(payload: CreateDocumentPayload): Promise<DocumentCreateResponse> {
      return create(payload);
    },

    async registerRecoveredAncestor(
      payload: RegisterRecoveredAncestorPayload,
    ): Promise<DocumentOpenResponse> {
      return registerRecoveredAncestor(payload);
    },

    async openAny(): Promise<DocumentOpenAnyResponse> {
      let chosen: string | null;
      try {
        chosen = await ports.dialogs.pickOpenPath();
      } catch (error) {
        return failure(
          "file-unreadable",
          `The open dialog failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (chosen === null) return failure("cancelled", "Open was cancelled");
      return openPathInternal(chosen, true);
    },

    async openDroppedFile(payload: DroppedFilePayload): Promise<DocumentOpenAnyResponse> {
      // The IPC payload parser already bounded the path and refused NUL bytes.
      // Refuse an unsupported extension and a missing target by name before the
      // bounded read, then hand the same trusted path to the canonical open.
      if (detectDocumentFormat(payload.path) === null) {
        return failure("unsupported-format", SUPPORTED_FORMATS_MESSAGE);
      }
      let size: number | null;
      try {
        size = ports.files.statSize(payload.path);
      } catch {
        return failure("file-unreadable", "The dropped file could not be inspected");
      }
      if (size === null) {
        return failure("file-unreadable", "The dropped file does not exist or is not a file");
      }
      // A drop has no record chooser: the DNA-only guard refuses a gel, a
      // protein, a failed parse or a multi-record file before a session opens.
      return openPathInternal(payload.path, false, true);
    },

    async inspectRecords(): Promise<InspectRecordsResponse> {
      return inspectRecords();
    },

    openRecords(payload: OpenRecordsPayload): Promise<OpenRecordsResponse> {
      return Promise.resolve(openRecords(payload));
    },

    setHybridization(payload: DocumentHybridizationPayload): Promise<OperationResponse> {
      return Promise.resolve(setHybridization(payload));
    },

    async importFeatures(payload: ImportFeaturesPayload): Promise<ImportFeaturesResponse> {
      return importFeatures(payload);
    },

    async open(): Promise<DocumentOpenResponse> {
      const picked = await pickOpenPath();
      if (!picked.ok) return picked.refusal;
      return openPath(picked.chosen);
    },

    async createGel(payload: CreateGelDocumentPayload): Promise<GelDocumentCreateResponse> {
      return createGel(payload);
    },

    async saveGel(payload: SaveGelDocumentPayload): Promise<GelDocumentSaveResponse> {
      const session = sessions.get(payload.documentId);
      if (session === undefined) return failure("unknown-document", "Unknown document session");
      if (session.path === null) return saveGelAsSession(session, payload);
      return saveGelToSession(session, payload);
    },

    async saveGelAs(payload: SaveGelDocumentPayload): Promise<GelDocumentSaveResponse> {
      const session = sessions.get(payload.documentId);
      if (session === undefined) return failure("unknown-document", "Unknown document session");
      return saveGelAsSession(session, payload);
    },

    async openPath(chosen: string): Promise<DocumentOpenResponse> {
      return openPath(chosen);
    },

    async openOsPath(chosen: string): Promise<DocumentOpenAnyResponse> {
      return openOsPath(chosen);
    },

    async save(payload: DocumentSavePayload): Promise<DocumentSaveResponse> {
      const session = sessions.get(payload.documentId);
      if (session === undefined) return failure("unknown-document", "Unknown document session");
      if (session.kind === "gel") {
        return failure(
          "unsupported-format",
          "This session is a gel analysis document; save it through the gel save path",
        );
      }
      const identity = assertSessionPayloadIdentity(session, payload);
      if (identity !== null) return identity;
      if (session.path === null || session.repository === null) {
        // Save on a document that has never been written asks for a location,
        // exactly like Save As. It still saves through this registered session.
        return saveAsSession(session, payload);
      }
      return saveToSession(session, payload, session.repository);
    },

    async saveAs(payload: DocumentSavePayload): Promise<DocumentSaveResponse> {
      const session = sessions.get(payload.documentId);
      if (session === undefined) return failure("unknown-document", "Unknown document session");
      if (session.kind === "gel") {
        return failure(
          "unsupported-format",
          "This session is a gel analysis document; save it through the gel save path",
        );
      }
      const identity = assertSessionPayloadIdentity(session, payload);
      if (identity !== null) return identity;
      return saveAsSession(session, payload);
    },

    async export(payload: DocumentExportPayload): Promise<DocumentExportResponse> {
      const target = moleculeSession(payload.documentId, {
        code: "unsupported-format",
        message:
          "A gel is saved only inside an .sdna project container; standalone .gel export is not implemented",
      });
      if (!target.ok) return target.refusal;
      const session = target.session;
      const identity = assertSessionPayloadIdentity(session, payload);
      if (identity !== null) return identity;
      const formatRefusal = exportFormatRefusal(payload.formatId);
      if (formatRefusal !== null) return formatRefusal;

      const selectionEpoch = currentWriteEpoch();
      const picked = await pickExportPath(
        suggestedSaveName(payload.document.name, payload.formatId),
        payload.formatId,
      );
      if (!picked.ok) return picked.refusal;
      const chosen = picked.chosen;
      const authorized = authorizeDialogTarget(ports.files, chosen, "export-document", [], {
        selectionEpoch,
      });
      if (!authorized.ok) {
        return redactRefusal(guardRefusal("export-failed", authorized.error), chosen);
      }
      const sizeRefusal = checkTargetSize(chosen, payload.formatId);
      if (sizeRefusal !== null) return sizeRefusal;
      const sourceHistoryRefusal = preflightSourceHistoryRefusal(
        payload.formatId,
        payload.document,
        payload.history,
        "export",
        chosen,
      );
      if (sourceHistoryRefusal !== null) return sourceHistoryRefusal;
      const targetHistoryRefusal = preflightTargetHistoryRefusal(
        chosen,
        payload.formatId,
        "export",
      );
      if (targetHistoryRefusal !== null) return targetHistoryRefusal;

      const repository = buildRepository({
        formatId: payload.formatId,
        targetPath: chosen,
        documentId: payload.document.documentId,
        writable: true,
        writeBytes: (bytes) => {
          writeTargetGuarded(chosen, bytes, authorized.authorization, {
            discardJournal: false,
            session,
          });
        },
      });
      const request: SaveRequest = {
        schemaVersion: SCHEMA_VERSION,
        baseRevision: payload.document.revision,
        document: payload.document,
        history: payload.history,
      };
      const result = await repository.save(request);
      if (result.status === "rejected") {
        return redactRefusal(
          failure(
            "export-failed",
            rejectionMessage(
              `The export was rejected (${result.reason}); no bytes were written`,
              result.diagnostics,
            ),
            result.diagnostics,
          ),
          chosen,
        );
      }
      const success: DocumentExportSuccess = {
        ok: true,
        formatId: payload.formatId,
        revision: result.revision,
        savedAt: result.savePoint.savedAt,
        capabilities: repository.capabilities,
        diagnostics: result.diagnostics,
      };
      return success;
    },

    async autosave(payload: DocumentSavePayload): Promise<DocumentAutosaveResponse> {
      const target = autosaveSession(payload.documentId, payload);
      if (!target.ok) return target.refusal;
      const session = target.session;

      // The journal is a sibling of the saved file, so `autosaveSession`
      // guarantees a path here.
      const savedRevision = session.savedRevision ?? 0;
      if (payload.document.revision < savedRevision) {
        return failure("stale-revision", "The document revision is older than the saved revision");
      }
      if (
        payload.document.revision === savedRevision &&
        sameSavedHistory(session, payload.history)
      ) {
        return unchangedAutosave(session, payload, savedRevision);
      }

      const targetBinding = session.sourceBinding;
      if (targetBinding === null) {
        return failure(
          "autosave-failed",
          "The document has no exact saved target binding for a journal",
        );
      }
      const preflightRefusal = savedTargetBindingRefusal(session, targetBinding, "before");
      if (preflightRefusal !== null) return preflightRefusal;
      const journalRefusal = writeAutosaveJournal(session, payload, savedRevision, targetBinding);
      if (journalRefusal !== null) return journalRefusal;

      session.name = payload.document.name;
      session.lastDocument = payload.document;
      if (!rememberTarget(session)) {
        return failure(
          "autosave-failed",
          "The journal was written but the recovery index could not record it, so it may not be discoverable after a restart",
        );
      }
      return journalWritten(session, payload, savedRevision);
    },

    async listRecoveryEntries(): Promise<RecoveryListResponse> {
      const index = readIndex();
      const entries: RecoveryEntry[] = [];
      const kept: RecoveryIndexEntry[] = [];

      for (const entry of index.entries) {
        const inspection = await inspectRecoveryEntry(entry);
        if (inspection.keep) kept.push(entry);
        if (inspection.listed !== null) entries.push(inspection.listed);
      }

      if (kept.length !== index.entries.length) writeIndex({ entries: kept });
      return { ok: true, entries };
    },

    async restoreRecoveryEntry(payload: RecoveryIdPayload): Promise<DocumentOpenResponse> {
      const entry = findEntry(payload.recoveryId);
      if (entry === null) return failure("unknown-recovery", "Unknown recovery entry");
      const read = readRecoveryJournal(entry);
      if (!read.ok) return read.refusal;
      const journal = read.journal;
      const savedRead = await readSavedState(entry);
      const decision = decideRecovery({
        journalBytes: read.bytes,
        saved: savedRead.saved,
        target: savedRead.state,
      });
      if (decision.action !== "promote") {
        return failure(
          "recovery-not-promotable",
          `Recovery was refused: ${decision.reason}`,
          decision.diagnostics,
        );
      }

      const token = ports.ids.documentToken();
      let restoredSession: DocumentSession | null = null;
      const repository = buildRepository({
        formatId: journal.formatId,
        targetPath: entry.targetPath,
        documentId: journal.documentId,
        writable: true,
        writeBytes: (bytes) => {
          if (restoredSession === null) {
            throw new GuardedWriteError(
              "identity-unavailable",
              "The restored session is not ready to save; refusing to write",
            );
          }
          const authorization = normalSaveAuthorization(restoredSession);
          const binding = writeTargetGuarded(entry.targetPath, bytes, authorization, {
            discardJournal: true,
            session: restoredSession,
          });
          restoredSession.sourceBinding = binding;
        },
      });
      const session: DocumentSession = {
        token,
        kind: "molecule",
        path: entry.targetPath,
        formatId: journal.formatId,
        canonicalDocumentId: journal.documentId,
        savedRevision: savedRead.saved?.revision ?? journal.baseRevision,
        savedHistoryFingerprint: historyFingerprint(savedRead.saved?.history ?? null),
        name: journal.document.name,
        repository,
        sourceBinding:
          savedRead.state.status === "present" ? savedRead.state.binding : journal.targetBinding,
        journalBinding: read.binding,
        journalTargetPath: entry.targetPath,
        lastDocument: journal.document,
      };
      restoredSession = session;
      sessions.set(token, session);
      rememberTarget(session);

      const descriptor: DocumentOpenSuccess = {
        ok: true,
        documentId: token,
        formatId: journal.formatId,
        document: journal.document,
        history: journal.history,
        savedRevision: session.savedRevision,
        savedHistoryFingerprint: session.savedHistoryFingerprint,
        recovered: true,
        diagnostics: [...decision.diagnostics, ...savedRead.diagnostics],
      };
      return descriptor;
    },

    async discardRecoveryEntry(payload: RecoveryIdPayload): Promise<OperationResponse> {
      const entry = findEntry(payload.recoveryId);
      if (entry === null) return failure("unknown-recovery", "Unknown recovery entry");
      const captured = captureRecoveryJournal(entry);
      if (!captured.ok) {
        if (captured.missing) {
          forgetTarget(entry.targetPath);
          return { ok: true };
        }
        return captured.refusal;
      }
      const decoded = decodeRecoveryJournal(captured.bytes);
      if (decoded.ok) {
        const savedRead = await readSavedState(entry);
        const decision = decideRecovery({
          journalBytes: captured.bytes,
          saved: savedRead.saved,
          target: savedRead.state,
        });
        if (decision.action === "refuse") {
          return redactRefusal(
            failure(
              "recovery-failed",
              `The stale journal is preserved: ${decision.reason}`,
              decision.diagnostics,
            ),
            entry.targetPath,
          );
        }
      }
      // An invalid journal is discardable per the recovery contract; a valid
      // one already passed the target-binding decision. Either way remove only
      // the exact journal bytes that were just inspected.
      const removalRefusal = discardBoundJournal(entry, captured.binding);
      if (removalRefusal !== null) return removalRefusal;
      forgetTarget(entry.targetPath);
      return { ok: true };
    },

    async close(payload: DocumentIdPayload): Promise<OperationResponse> {
      if (!sessions.delete(payload.documentId)) {
        return failure("unknown-document", "Unknown document session");
      }
      // The journal is intentionally left in place: closing without saving is an
      // unsaved-work case that must remain recoverable.
      return { ok: true };
    },

    sessionInfo(documentId: string): DocumentSessionInfo | null {
      const session = sessions.get(documentId);
      if (session === undefined) return null;
      return { path: session.path, name: session.name, formatId: session.formatId };
    },

    sourceBinding(documentId: string): FileBinding | null {
      return sessions.get(documentId)?.sourceBinding ?? null;
    },

    isTargetOpen(targetPath: string): boolean {
      const target = path.resolve(targetPath);
      const candidates: DocumentSession[] = [];
      for (const session of sessions.values()) {
        if (session.path === null) continue;
        if (path.resolve(session.path) === target) return true;
        if (session.sourceBinding !== null) candidates.push(session);
      }
      if (candidates.length === 0) return false;
      const observed = observedTargetIdentity(targetPath);
      if (observed === null) return false;
      return candidates.some(
        (session) =>
          session.sourceBinding !== null &&
          observedIdentityAliases(observed, session.sourceBinding),
      );
    },
  };
}
