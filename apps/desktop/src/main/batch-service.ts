/**
 * Batch format conversion over the existing repository/codec surface.
 *
 * The service is Electron-free and filesystem-free: a folder choice, file
 * listing, reads and atomic writes all arrive through injected ports. Planning
 * is a dry run that only lists what would happen; `run` performs the writes.
 *
 * Invariants:
 * - No output is written during planning.
 * - Every output goes through the formats durable-write contract (sibling
 *   temporary file, fsync, atomic rename), so a failed file never leaves a
 *   half-written target or a truncated existing file.
 * - One failing file does not stop the other files.
 * - Renderer-facing entries carry base names only, never absolute paths.
 */
import {
  DocumentAuthority,
  isGelDocument,
  SCHEMA_VERSION,
  type Diagnostic,
  type DocumentRepository,
  type SaveRequest,
  type Timestamp,
} from "@slapgene/core";
import {
  fileBindingsEqual,
  historyFingerprint,
  PROJECT_LIMITS,
  readProjectFile,
  upsertProjectDocument,
  writeProjectFile,
  type DocumentRepositoryOptions,
  type ProjectDocumentRecord,
  type ProjectFile,
} from "@slapgene/formats";

import {
  DOCUMENT_FORMAT_IDS,
  documentRefusal,
  isDocumentFormatId,
  type BatchCollisionPolicy,
  type BatchEntryAction,
  type BatchEntryOutcome,
  type BatchPlanEntry,
  type BatchPlanPayload,
  type BatchPlanResponse,
  type BatchPlanSuccess,
  type BatchRunEntry,
  type BatchRunResponse,
  type BatchRunSuccess,
  type DocumentFormatId,
  type DocumentRefusal,
  type HistoryTrimPlanEntry,
  type HistoryTrimPlanPayload,
  type HistoryTrimPlanResponse,
  type HistoryTrimPlanSuccess,
  type SaveSelectedHistoryTrimEntry,
  type SaveSelectedHistoryTrimPayload,
  type SaveSelectedHistoryTrimResponse,
  type SaveSelectedHistoryTrimSuccess,
} from "../shared/ipc";
import {
  documentByteLimit,
  documentExtension,
  documentExtensions,
  isBatchSourceFormat,
  isWritableFormatId,
} from "./document-format";
import {
  authorizeNewTarget,
  authorizeSessionTarget,
  GuardedWriteError,
  writeGuardedDurably,
  type FileBinding,
  type GuardedWritePort,
} from "./durable-export";

export const BATCH_LIMITS = Object.freeze({
  maxEntries: 5_000,
});

export interface BatchFilePort extends GuardedWritePort {
  /** Every regular file name in the directory, base names only. */
  listFiles(directory: string): readonly string[];
  readFile(path: string): Uint8Array;
  statSize(path: string): number | null;
}

export interface BatchDirectoryPort {
  pickDirectory(): Promise<string | null>;
}

export interface BatchClockPort {
  now(): Timestamp;
}

export interface BatchIdPort {
  batchId(): string;
  writeToken(): string;
  documentId(): string;
}

export interface BatchServicePorts {
  readonly files: BatchFilePort;
  readonly dialogs: BatchDirectoryPort;
  readonly clock: BatchClockPort;
  readonly ids: BatchIdPort;
  readonly createRepository: (options: DocumentRepositoryOptions) => DocumentRepository;
  /** True when a target or path alias is owned by an open document session. */
  readonly isTargetOpen: (targetPath: string) => boolean;
}

export interface BatchService {
  plan(payload: BatchPlanPayload): Promise<BatchPlanResponse>;
  run(payload: { readonly batchId: string }): Promise<BatchRunResponse>;
  planHistoryTrim(payload: HistoryTrimPlanPayload): Promise<HistoryTrimPlanResponse>;
  saveSelectedHistoryTrim(
    payload: SaveSelectedHistoryTrimPayload,
  ): Promise<SaveSelectedHistoryTrimResponse>;
}

interface PlannedEntry extends BatchPlanEntry {
  readonly sourcePath: string;
  readonly targetPath: string;
  /** Project sources convert one record per planned entry. */
  readonly sourceDocumentId?: string;
}

interface PendingPlan {
  readonly batchId: string;
  readonly sourceFormatId: DocumentFormatId;
  readonly targetFormatId: DocumentFormatId;
  readonly collisionPolicy: BatchCollisionPolicy;
  readonly entries: readonly PlannedEntry[];
}

interface PendingHistoryTrimEntry {
  readonly entryId: string;
  readonly sourceName: string;
  readonly sourcePath: string;
  readonly binding: FileBinding | null;
  readonly action: HistoryTrimPlanEntry["action"];
  readonly diagnostics: readonly Diagnostic[];
}

interface PendingHistoryTrimPlan {
  readonly batchId: string;
  readonly maxDepth: number;
  readonly entries: readonly PendingHistoryTrimEntry[];
}

const COLLISION_POLICIES: ReadonlySet<BatchCollisionPolicy> = new Set(["suffix", "skip", "fail"]);

type TrimProjectResult =
  | {
      readonly ok: true;
      readonly file: ProjectFile;
      readonly beforeEvents: number;
      readonly afterEvents: number;
      readonly changed: boolean;
      readonly moleculeHistoryCount: number;
      readonly diagnostics: readonly Diagnostic[];
    }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] };

function trimProjectHistory(
  file: ProjectFile,
  maxDepth: number,
  clock: BatchClockPort,
): TrimProjectResult {
  let nextFile = file;
  let beforeEvents = 0;
  let afterEvents = 0;
  let moleculeHistoryCount = 0;
  let changed = false;
  const diagnostics: Diagnostic[] = [];

  for (const record of file.documents) {
    if (isGelDocument(record.document) || record.history === null) continue;
    moleculeHistoryCount += 1;
    beforeEvents += record.history.events.length;
    const authority = DocumentAuthority.create([
      { document: record.document, history: record.history },
    ]);
    if (!authority.ok) {
      return { ok: false, diagnostics: [...diagnostics, ...authority.diagnostics] };
    }
    const trimmed = authority.value.trimHistoryByDepth(record.document.documentId, maxDepth);
    if (!trimmed.ok || trimmed.value === null) {
      return {
        ok: false,
        diagnostics: [
          ...diagnostics,
          ...(trimmed.ok
            ? [
                batchDiagnostic(
                  "batch.history-trim-empty",
                  "$.history",
                  "History retention unexpectedly removed the graph",
                ),
              ]
            : trimmed.diagnostics),
        ],
      };
    }
    afterEvents += trimmed.value.events.length;
    if (historyFingerprint(trimmed.value) === historyFingerprint(record.history)) continue;
    const updated = upsertProjectDocument(
      nextFile,
      { document: record.document, history: trimmed.value },
      file.manifest.projectId,
      clock,
    );
    if (!updated.ok) {
      return { ok: false, diagnostics: [...diagnostics, ...updated.diagnostics] };
    }
    nextFile = updated.value;
    changed = true;
    diagnostics.push(...updated.diagnostics);
  }

  return {
    ok: true,
    file: nextFile,
    beforeEvents,
    afterEvents,
    changed,
    moleculeHistoryCount,
    diagnostics,
  };
}

function failure(
  code: Parameters<typeof documentRefusal>[0],
  message: string,
  diagnostics: readonly Diagnostic[] = [],
): DocumentRefusal {
  return documentRefusal(code, message, diagnostics);
}

function batchDiagnostic(
  code: string,
  path: string,
  message: string,
  severity: Diagnostic["severity"] = "error",
): Diagnostic {
  return { code, path, message, severity };
}

function directorySeparator(directory: string): string {
  return directory.includes("\\") && !directory.includes("/") ? "\\" : "/";
}

function joinPath(directory: string, name: string): string {
  const separator = directorySeparator(directory);
  if (directory.endsWith("/") || directory.endsWith("\\")) return `${directory}${name}`;
  return `${directory}${separator}${name}`;
}

function stem(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? name : name.slice(0, dot);
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot).toLowerCase();
}

function suffixedName(base: string, extension: string, index: number): string {
  return `${base} (${String(index)})${extension}`;
}

function isSourceFile(name: string, formatId: DocumentFormatId): boolean {
  return documentExtensions(formatId).includes(extensionOf(name));
}

function redact(message: string, directory: string): string {
  return directory.length === 0 ? message : message.split(directory).join("[folder]");
}

/** Validate the plan payload independently of the IPC layer. */
function validatePlanPayload(payload: BatchPlanPayload): DocumentRefusal | null {
  if (!isDocumentFormatId(payload.sourceFormatId)) {
    return failure("unsupported-format", "The source format is not supported");
  }
  if (!isDocumentFormatId(payload.targetFormatId)) {
    return failure("unsupported-format", "The target format is not supported");
  }
  if (!isBatchSourceFormat(payload.sourceFormatId)) {
    return failure(
      "unsupported-format",
      "This source format has no batch reader; choose .dna, GenBank, FASTA, FASTQ, EMBL or .sdna.",
    );
  }
  if (!COLLISION_POLICIES.has(payload.collisionPolicy)) {
    return failure("invalid-payload", "The collision policy is not supported");
  }
  return null;
}

interface ConversionSuccess {
  readonly ok: true;
  readonly bytes: Uint8Array;
  readonly diagnostics: readonly Diagnostic[];
}

interface ConversionFailure {
  readonly ok: false;
  readonly diagnostics: readonly Diagnostic[];
}

/** The chosen output folder, or why the user never reached one. */
async function chooseDirectory(
  dialogs: BatchDirectoryPort,
): Promise<
  | { readonly ok: true; readonly directory: string }
  | { readonly ok: false; readonly refusal: DocumentRefusal }
> {
  let directory: string | null;
  try {
    directory = await dialogs.pickDirectory();
  } catch (error) {
    return {
      ok: false,
      refusal: failure("batch-failed", `The folder dialog failed: ${describeError(error)}`),
    };
  }
  if (directory === null) {
    return { ok: false, refusal: failure("cancelled", "Batch conversion was cancelled") };
  }
  return { ok: true, directory };
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function listDirectory(
  files: BatchFilePort,
  directory: string,
):
  | { readonly ok: true; readonly names: readonly string[] }
  | { readonly ok: false; readonly refusal: DocumentRefusal } {
  try {
    return { ok: true, names: files.listFiles(directory) };
  } catch (error) {
    return {
      ok: false,
      refusal: failure(
        "batch-failed",
        `The folder could not be read: ${redact(describeError(error), directory)}`,
      ),
    };
  }
}

interface Allocation {
  readonly targetName: string;
  readonly action: BatchEntryAction;
  readonly diagnostics: Diagnostic[];
}

type Allocate = (base: string, sourceName: string) => Allocation;

function nextFreeName(base: string, extension: string, reserved: ReadonlySet<string>): string {
  let index = 1;
  while (reserved.has(suffixedName(base, extension, index).toLowerCase())) {
    index += 1;
  }
  return suffixedName(base, extension, index);
}

/** A taken output name under `skip` is skipped, under `fail` it blocks. */
function collide(
  base: string,
  extension: string,
  targetName: string,
  sourceName: string,
  policy: BatchCollisionPolicy,
  reserved: ReadonlySet<string>,
): Allocation {
  if (policy === "suffix") {
    return {
      targetName: nextFreeName(base, extension, reserved),
      action: "convert",
      diagnostics: [],
    };
  }
  if (policy === "skip") {
    return {
      targetName,
      action: "skip",
      diagnostics: [
        batchDiagnostic(
          "batch.collision",
          `$.${sourceName}`,
          `An output named ${targetName} already exists; the file is skipped`,
          "warning",
        ),
      ],
    };
  }
  return {
    targetName,
    action: "blocked",
    diagnostics: [
      batchDiagnostic(
        "batch.collision",
        `$.${sourceName}`,
        `An output named ${targetName} already exists; the file is blocked`,
      ),
    ],
  };
}

/** Allocates each output name exactly once; only converted names are reserved. */
function createAllocator(
  reserved: Set<string>,
  targetExtension: string,
  collisionPolicy: BatchCollisionPolicy,
): Allocate {
  return (base, sourceName) => {
    const targetName = `${base}${targetExtension}`;
    if (!reserved.has(targetName.toLowerCase())) {
      reserved.add(targetName.toLowerCase());
      return { targetName, action: "convert", diagnostics: [] };
    }
    const allocation = collide(
      base,
      targetExtension,
      targetName,
      sourceName,
      collisionPolicy,
      reserved,
    );
    if (allocation.action === "convert") reserved.add(allocation.targetName.toLowerCase());
    return allocation;
  };
}

function planPlainSource(directory: string, allocate: Allocate, sourceName: string): PlannedEntry {
  const allocated = allocate(stem(sourceName), sourceName);
  return {
    sourceName,
    targetName: allocated.targetName,
    action: allocated.action,
    diagnostics: allocated.diagnostics,
    sourcePath: joinPath(directory, sourceName),
    targetPath: joinPath(directory, allocated.targetName),
  };
}

type ProjectRead =
  | { readonly ok: true; readonly records: readonly ProjectDocumentRecord[] }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly diagnostics: readonly Diagnostic[];
    };

/** Read one `.sdna` source and keep only the molecule records. */
function readProjectRecords(
  files: BatchFilePort,
  sourcePath: string,
  sourceFormatId: DocumentFormatId,
): ProjectRead {
  let size: number | null;
  try {
    size = files.statSize(sourcePath);
  } catch {
    return {
      ok: false,
      code: "batch.read-failed",
      message: "The project file could not be inspected",
      diagnostics: [],
    };
  }
  if (size === null) {
    return {
      ok: false,
      code: "batch.missing-file",
      message: "The project file is missing",
      diagnostics: [],
    };
  }
  if (size > documentByteLimit(sourceFormatId)) {
    return {
      ok: false,
      code: "batch.file-too-large",
      message: `The project file is ${String(size)} bytes`,
      diagnostics: [],
    };
  }
  let bytes: Uint8Array;
  try {
    bytes = files.readFile(sourcePath);
  } catch {
    return {
      ok: false,
      code: "batch.read-failed",
      message: "The project file could not be read",
      diagnostics: [],
    };
  }
  const decoded = readProjectFile(bytes);
  if (!decoded.ok) {
    return {
      ok: false,
      code: "batch.project-unreadable",
      message: "The project container is invalid; no document was written from it",
      diagnostics: decoded.diagnostics,
    };
  }
  if (decoded.value.documents.length === 0) {
    return {
      ok: false,
      code: "batch.project-empty",
      message: "The project container holds no documents",
      diagnostics: [],
    };
  }
  const records = decoded.value.documents.filter((record) => !isGelDocument(record.document));
  if (records.length === 0) {
    return {
      ok: false,
      code: "batch.project-no-molecules",
      message:
        "The project container holds only gel analysis documents, which are not batch inputs",
      diagnostics: [],
    };
  }
  return { ok: true, records };
}

function projectFailureEntry(
  directory: string,
  allocate: Allocate,
  sourceName: string,
  sourcePath: string,
  read: Extract<ProjectRead, { readonly ok: false }>,
): PlannedEntry {
  const allocated = allocate(stem(sourceName), sourceName);
  return {
    sourceName,
    targetName: allocated.targetName,
    action: "blocked",
    diagnostics: [
      ...allocated.diagnostics,
      batchDiagnostic(read.code, `$.${sourceName}`, read.message),
      ...read.diagnostics,
    ],
    sourcePath,
    targetPath: joinPath(directory, allocated.targetName),
  };
}

/** A project source converts one planned entry per molecule record. */
function planProjectSource(
  directory: string,
  allocate: Allocate,
  files: BatchFilePort,
  sourceFormatId: DocumentFormatId,
  sourceName: string,
): PlannedEntry[] {
  const base = stem(sourceName);
  const sourcePath = joinPath(directory, sourceName);
  const read = readProjectRecords(files, sourcePath, sourceFormatId);
  if (!read.ok) {
    return [projectFailureEntry(directory, allocate, sourceName, sourcePath, read)];
  }
  return read.records.map((record, index) => {
    const documentBase = read.records.length === 1 ? base : `${base} (${String(index + 1)})`;
    const displayName =
      read.records.length === 1 ? sourceName : `${sourceName} #${String(index + 1)}`;
    const allocated = allocate(documentBase, displayName);
    return {
      sourceName: displayName,
      targetName: allocated.targetName,
      action: allocated.action,
      diagnostics: allocated.diagnostics,
      sourcePath,
      targetPath: joinPath(directory, allocated.targetName),
      sourceDocumentId: record.document.documentId,
    };
  });
}

function readSourceBytes(
  files: BatchFilePort,
  sourcePath: string,
  sourceFormatId: DocumentFormatId,
):
  | { readonly ok: true; readonly bytes: Uint8Array; readonly binding: FileBinding }
  | { readonly ok: false; readonly diagnostic: Diagnostic } {
  let size: number | null;
  try {
    size = files.statSize(sourcePath);
  } catch {
    return {
      ok: false,
      diagnostic: batchDiagnostic(
        "batch.read-failed",
        "$.source",
        "The source file could not be read",
      ),
    };
  }
  if (size === null) {
    return {
      ok: false,
      diagnostic: batchDiagnostic("batch.missing-file", "$.source", "The source file is missing"),
    };
  }
  if (size > documentByteLimit(sourceFormatId)) {
    return {
      ok: false,
      diagnostic: batchDiagnostic(
        "batch.file-too-large",
        "$.source",
        `The source file is ${String(size)} bytes`,
      ),
    };
  }
  let captured;
  try {
    captured = files.captureFile(sourcePath);
  } catch {
    return {
      ok: false,
      diagnostic: batchDiagnostic(
        "batch.read-failed",
        "$.source",
        "The source file could not be read",
      ),
    };
  }
  if (captured.status === "missing") {
    return {
      ok: false,
      diagnostic: batchDiagnostic("batch.missing-file", "$.source", "The source file is missing"),
    };
  }
  if (captured.status === "unreadable") {
    return {
      ok: false,
      diagnostic: batchDiagnostic(
        "batch.read-failed",
        "$.source",
        "The source file could not be read",
      ),
    };
  }
  if (captured.status === "invalid") {
    return {
      ok: false,
      diagnostic: batchDiagnostic(
        "batch.read-failed",
        "$.source",
        "The source file is not a readable regular file",
      ),
    };
  }
  if (captured.bytes.length > documentByteLimit(sourceFormatId)) {
    return {
      ok: false,
      diagnostic: batchDiagnostic(
        "batch.file-too-large",
        "$.source",
        `The source file is ${String(captured.bytes.length)} bytes`,
      ),
    };
  }
  return { ok: true, bytes: captured.bytes, binding: captured.binding };
}

export function createBatchService(ports: BatchServicePorts): BatchService {
  const pending = new Map<string, PendingPlan>();
  const pendingHistoryTrimPlans = new Map<string, PendingHistoryTrimPlan>();

  function historyTrimPlanEntry(
    batchId: string,
    index: number,
    directory: string,
    sourceName: string,
    maxDepth: number,
  ): { readonly internal: PendingHistoryTrimEntry; readonly visible: HistoryTrimPlanEntry } {
    const entryId = `${batchId}:${String(index)}`;
    const sourcePath = joinPath(directory, sourceName);
    const blocked = (
      code: string,
      message: string,
      binding: FileBinding | null = null,
    ): { readonly internal: PendingHistoryTrimEntry; readonly visible: HistoryTrimPlanEntry } => {
      const diagnostics = [batchDiagnostic(code, "$.source", message)];
      return {
        internal: {
          entryId,
          sourceName,
          sourcePath,
          binding,
          action: "blocked",
          diagnostics,
        },
        visible: {
          entryId,
          sourceName,
          beforeEvents: null,
          afterEvents: null,
          action: "blocked",
          diagnostics,
        },
      };
    };

    if (ports.isTargetOpen(sourcePath)) {
      return blocked(
        "batch.history-target-open",
        "This project is open in an editor session; close it before batch trimming",
      );
    }
    const sizeFailure = historySourceSizeFailure(sourcePath);
    if (sizeFailure !== null) return blocked(sizeFailure.code, sizeFailure.message);
    const captured = ports.files.captureFile(sourcePath);
    if (captured.status !== "captured") {
      return blocked(
        `batch.history-${captured.status}`,
        "The project could not be captured for a safe History trim",
      );
    }
    if (captured.bytes.length > PROJECT_LIMITS.maxContainerBytes) {
      return blocked(
        "batch.history-file-too-large",
        "The project exceeds the supported container size",
        captured.binding,
      );
    }
    const parsed = readProjectFile(captured.bytes);
    if (!parsed.ok) {
      return {
        internal: {
          entryId,
          sourceName,
          sourcePath,
          binding: captured.binding,
          action: "blocked",
          diagnostics: parsed.diagnostics,
        },
        visible: {
          entryId,
          sourceName,
          beforeEvents: null,
          afterEvents: null,
          action: "blocked",
          diagnostics: parsed.diagnostics,
        },
      };
    }
    const trimmed = trimProjectHistory(parsed.value, maxDepth, ports.clock);
    if (!trimmed.ok) {
      return {
        internal: {
          entryId,
          sourceName,
          sourcePath,
          binding: captured.binding,
          action: "blocked",
          diagnostics: trimmed.diagnostics,
        },
        visible: {
          entryId,
          sourceName,
          beforeEvents: null,
          afterEvents: null,
          action: "blocked",
          diagnostics: trimmed.diagnostics,
        },
      };
    }
    if (trimmed.moleculeHistoryCount === 0) {
      const diagnostics = [
        batchDiagnostic(
          "batch.history-none",
          "$.history",
          "The project contains no molecule History graphs to trim",
          "warning",
        ),
      ];
      return {
        internal: {
          entryId,
          sourceName,
          sourcePath,
          binding: captured.binding,
          action: "skip",
          diagnostics,
        },
        visible: {
          entryId,
          sourceName,
          beforeEvents: 0,
          afterEvents: 0,
          action: "skip",
          diagnostics,
        },
      };
    }
    if (!trimmed.changed) {
      const diagnostics = [
        batchDiagnostic(
          "batch.history-within-depth",
          "$.history",
          `All History is already within ${String(maxDepth)} levels`,
          "warning",
        ),
      ];
      return {
        internal: {
          entryId,
          sourceName,
          sourcePath,
          binding: captured.binding,
          action: "skip",
          diagnostics,
        },
        visible: {
          entryId,
          sourceName,
          beforeEvents: trimmed.beforeEvents,
          afterEvents: trimmed.afterEvents,
          action: "skip",
          diagnostics,
        },
      };
    }
    return {
      internal: {
        entryId,
        sourceName,
        sourcePath,
        binding: captured.binding,
        action: "trim",
        diagnostics: trimmed.diagnostics,
      },
      visible: {
        entryId,
        sourceName,
        beforeEvents: trimmed.beforeEvents,
        afterEvents: trimmed.afterEvents,
        action: "trim",
        diagnostics: trimmed.diagnostics,
      },
    };
  }

  function blockedHistoryTrimPlanEntry(
    batchId: string,
    index: number,
    directory: string,
    sourceName: string,
  ): { readonly internal: PendingHistoryTrimEntry; readonly visible: HistoryTrimPlanEntry } {
    const entryId = `${batchId}:${String(index)}`;
    const diagnostics = [
      batchDiagnostic(
        "batch.history-plan-failed",
        "$.source",
        "The project could not be safely inspected",
      ),
    ];
    return {
      internal: {
        entryId,
        sourceName,
        sourcePath: joinPath(directory, sourceName),
        binding: null,
        action: "blocked",
        diagnostics,
      },
      visible: {
        entryId,
        sourceName,
        beforeEvents: null,
        afterEvents: null,
        action: "blocked",
        diagnostics,
      },
    };
  }

  function executeHistoryTrimEntry(
    entry: PendingHistoryTrimEntry,
    maxDepth: number,
  ): SaveSelectedHistoryTrimEntry {
    if (entry.action !== "trim" || entry.binding === null) {
      return {
        entryId: entry.entryId,
        sourceName: entry.sourceName,
        outcome: entry.action === "skip" ? "skipped" : "failed",
        diagnostics: [...entry.diagnostics],
      };
    }
    if (ports.isTargetOpen(entry.sourcePath)) {
      return failedHistoryTrimEntry(entry, [
        batchDiagnostic(
          "batch.history-target-open",
          "$.source",
          "The project was opened after planning; nothing was written",
        ),
      ]);
    }
    const prepared = prepareHistoryTrimWrite(entry, maxDepth);
    if (!prepared.ok) return failedHistoryTrimEntry(entry, prepared.diagnostics);
    if (ports.isTargetOpen(entry.sourcePath)) {
      return failedHistoryTrimEntry(entry, [
        batchDiagnostic(
          "batch.history-target-open",
          "$.source",
          "The project is open in an editor session; nothing was written",
        ),
      ]);
    }
    const authorization = authorizeSessionTarget(entry.sourcePath, entry.binding, "batch");
    const written = writeGuardedDurably(ports.files, authorization, prepared.bytes);
    if (!written.ok) {
      return failedHistoryTrimEntry(entry, [batchWriteDiagnostic(written.error)]);
    }
    return {
      entryId: entry.entryId,
      sourceName: entry.sourceName,
      outcome: "trimmed",
      diagnostics: [...entry.diagnostics, ...prepared.diagnostics],
    };
  }

  function failedHistoryTrimEntry(
    entry: PendingHistoryTrimEntry,
    diagnostics: readonly Diagnostic[],
  ): SaveSelectedHistoryTrimEntry {
    return {
      entryId: entry.entryId,
      sourceName: entry.sourceName,
      outcome: "failed",
      diagnostics: [...entry.diagnostics, ...diagnostics],
    };
  }

  function historySourceSizeFailure(sourcePath: string): Diagnostic | null {
    const reportedSize = ports.files.statSize(sourcePath);
    if (reportedSize === null) {
      return batchDiagnostic(
        "batch.history-unreadable",
        "$.source",
        "The project could not be sized before reading",
      );
    }
    return reportedSize > PROJECT_LIMITS.maxContainerBytes
      ? batchDiagnostic(
          "batch.history-file-too-large",
          "$.source",
          "The project cannot be safely read within the supported container bound",
        )
      : null;
  }

  function prepareHistoryTrimWrite(
    entry: PendingHistoryTrimEntry,
    maxDepth: number,
  ):
    | { readonly ok: true; readonly bytes: Uint8Array; readonly diagnostics: readonly Diagnostic[] }
    | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] } {
    const sizeFailure = historySourceSizeFailure(entry.sourcePath);
    if (sizeFailure !== null) return { ok: false, diagnostics: [sizeFailure] };
    const captured = ports.files.captureFile(entry.sourcePath);
    if (
      captured.status !== "captured" ||
      entry.binding === null ||
      !fileBindingsEqual(captured.binding, entry.binding)
    ) {
      return {
        ok: false,
        diagnostics: [
          batchDiagnostic(
            "batch.history-target-changed",
            "$.source",
            "The project changed after planning; its bytes were left untouched",
          ),
        ],
      };
    }
    const parsed = readProjectFile(captured.bytes);
    if (!parsed.ok) return { ok: false, diagnostics: parsed.diagnostics };
    const trimmed = trimProjectHistory(parsed.value, maxDepth, ports.clock);
    if (!trimmed.ok) return { ok: false, diagnostics: trimmed.diagnostics };
    if (!trimmed.changed) {
      return {
        ok: false,
        diagnostics: [
          batchDiagnostic(
            "batch.history-plan-stale",
            "$.history",
            "The planned History trim is no longer applicable; nothing was written",
          ),
        ],
      };
    }
    const encoded = writeProjectFile(trimmed.file, ports.clock);
    if (!encoded.ok) return { ok: false, diagnostics: encoded.diagnostics };
    return { ok: true, bytes: encoded.value, diagnostics: trimmed.diagnostics };
  }

  function executeHistoryTrimEntrySafely(
    entry: PendingHistoryTrimEntry,
    maxDepth: number,
  ): SaveSelectedHistoryTrimEntry {
    try {
      return executeHistoryTrimEntry(entry, maxDepth);
    } catch {
      return {
        entryId: entry.entryId,
        sourceName: entry.sourceName,
        outcome: "failed",
        diagnostics: [
          ...entry.diagnostics,
          batchDiagnostic(
            "batch.history-trim-failed",
            "$.source",
            "The project could not be trimmed safely; no success was recorded",
          ),
        ],
      };
    }
  }

  async function convert(
    sourceBytes: Uint8Array,
    sourceFormatId: DocumentFormatId,
    targetFormatId: DocumentFormatId,
    documentId: string,
  ): Promise<ConversionSuccess | ConversionFailure> {
    if (!isWritableFormatId(sourceFormatId) || !isWritableFormatId(targetFormatId)) {
      // Plain text is import-only; a plan that reached here with it is refused
      // rather than handed to a repository that has no writer for it.
      return {
        ok: false,
        diagnostics: [
          batchDiagnostic(
            "batch.unsupported-format",
            "$.format",
            "Plain text has no batch reader or writer",
          ),
        ],
      };
    }
    const sourceRepository = ports.createRepository({
      formatId: sourceFormatId,
      store: {
        read: () => sourceBytes,
        write: () => {
          throw new Error("read-only source store");
        },
      },
      now: () => ports.clock.now(),
      documentId,
    });
    const loaded = await sourceRepository.load(documentId);
    if (loaded.status !== "loaded") {
      return {
        ok: false,
        diagnostics:
          loaded.diagnostics.length > 0
            ? loaded.diagnostics
            : [
                batchDiagnostic(
                  "batch.load-failed",
                  "$.source",
                  "The source file could not be parsed",
                ),
              ],
      };
    }

    let encoded: Uint8Array | null = null;
    const targetRepository = ports.createRepository({
      formatId: targetFormatId,
      store: {
        read: () => null,
        write: (bytes: Uint8Array): void => {
          encoded = bytes;
        },
      },
      now: () => ports.clock.now(),
      documentId: loaded.document.documentId,
    });
    const request: SaveRequest = {
      schemaVersion: SCHEMA_VERSION,
      baseRevision: loaded.document.revision,
      document: loaded.document,
      history: loaded.history,
    };
    const saved = await targetRepository.save(request);
    if (saved.status !== "saved" || encoded === null) {
      return {
        ok: false,
        diagnostics:
          saved.status === "rejected" && saved.diagnostics.length > 0
            ? saved.diagnostics
            : [
                batchDiagnostic(
                  "batch.encode-failed",
                  "$.target",
                  "The target format could not encode the document",
                ),
              ],
      };
    }
    return {
      ok: true,
      bytes: encoded,
      diagnostics: [...loaded.diagnostics, ...saved.diagnostics],
    };
  }

  function batchWriteDiagnostic(error: GuardedWriteError): Diagnostic {
    if (error.code === "target-present") {
      return batchDiagnostic(
        "batch.collision",
        "$.target",
        "An output with this name appeared after the plan was made; the file is not overwritten",
      );
    }
    if (error.code === "target-aliased") {
      return batchDiagnostic(
        "batch.collision",
        "$.target",
        "The output target aliases its source file; nothing was overwritten",
      );
    }
    return batchDiagnostic(
      `batch.${error.code}`,
      "$.target",
      `The output could not be written: ${error.message}`,
    );
  }

  /**
   * One plan entry. A skipped or blocked entry reports its planned diagnostics;
   * a converted entry re-reads, converts and re-checks the target so a failure
   * never stops the rest of the batch.
   */
  async function executeEntry(entry: PlannedEntry, batch: PendingPlan): Promise<BatchRunEntry> {
    const names = { sourceName: entry.sourceName, targetName: entry.targetName };
    const planned = [...entry.diagnostics];
    if (entry.action !== "convert") {
      const outcome: BatchEntryOutcome = entry.action === "skip" ? "skipped" : "failed";
      return { ...names, outcome, diagnostics: planned };
    }

    const source = readSourceBytes(ports.files, entry.sourcePath, batch.sourceFormatId);
    if (!source.ok) {
      return { ...names, outcome: "failed", diagnostics: [...planned, source.diagnostic] };
    }

    const converted = await convert(
      source.bytes,
      batch.sourceFormatId,
      batch.targetFormatId,
      entry.sourceDocumentId ?? ports.ids.documentId(),
    );
    if (!converted.ok) {
      return { ...names, outcome: "failed", diagnostics: [...planned, ...converted.diagnostics] };
    }

    // Batch outputs never replace an existing target. Authorize absence now
    // and let the shared guard re-check again after the temporary bytes are
    // durable and immediately before the no-replace commit.
    const authorized = authorizeNewTarget(ports.files, entry.targetPath, "batch", [source.binding]);
    if (!authorized.ok) {
      return {
        ...names,
        outcome: "failed",
        diagnostics: [...planned, batchWriteDiagnostic(authorized.error)],
      };
    }
    const written = writeGuardedDurably(ports.files, authorized.authorization, converted.bytes);
    if (!written.ok) {
      return {
        ...names,
        outcome: "failed",
        diagnostics: [...planned, batchWriteDiagnostic(written.error)],
      };
    }
    return {
      ...names,
      outcome: "converted",
      diagnostics: [...planned, ...converted.diagnostics],
    };
  }

  return {
    async plan(payload: BatchPlanPayload): Promise<BatchPlanResponse> {
      const invalid = validatePlanPayload(payload);
      if (invalid !== null) return invalid;

      const chosen = await chooseDirectory(ports.dialogs);
      if (!chosen.ok) return chosen.refusal;
      const directory = chosen.directory;

      const listed = listDirectory(ports.files, directory);
      if (!listed.ok) return listed.refusal;

      const sources = listed.names
        .filter((name) => isSourceFile(name, payload.sourceFormatId))
        .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
      if (sources.length > BATCH_LIMITS.maxEntries) {
        return failure(
          "batch-failed",
          `The folder contains ${String(sources.length)} source files; the limit is ${String(BATCH_LIMITS.maxEntries)}`,
        );
      }

      const allocate = createAllocator(
        new Set(listed.names.map((name) => name.toLowerCase())),
        documentExtension(payload.targetFormatId),
        payload.collisionPolicy,
      );
      const entries: PlannedEntry[] = [];

      for (const sourceName of sources) {
        if (payload.sourceFormatId === DOCUMENT_FORMAT_IDS.opengeneProject) {
          entries.push(
            ...planProjectSource(
              directory,
              allocate,
              ports.files,
              payload.sourceFormatId,
              sourceName,
            ),
          );
          continue;
        }
        entries.push(planPlainSource(directory, allocate, sourceName));
      }

      if (entries.length > BATCH_LIMITS.maxEntries) {
        return failure(
          "batch-failed",
          `The plan expands to ${String(entries.length)} outputs; the limit is ${String(BATCH_LIMITS.maxEntries)}`,
        );
      }

      const batchId = ports.ids.batchId();
      pending.set(batchId, {
        batchId,
        sourceFormatId: payload.sourceFormatId,
        targetFormatId: payload.targetFormatId,
        collisionPolicy: payload.collisionPolicy,
        entries,
      });

      const success: BatchPlanSuccess = {
        ok: true,
        batchId,
        sourceFormatId: payload.sourceFormatId,
        targetFormatId: payload.targetFormatId,
        collisionPolicy: payload.collisionPolicy,
        entries: entries.map((entry) => ({
          sourceName: entry.sourceName,
          targetName: entry.targetName,
          action: entry.action,
          diagnostics: entry.diagnostics,
        })),
        summary: {
          total: entries.length,
          convert: entries.filter((entry) => entry.action === "convert").length,
          skip: entries.filter((entry) => entry.action === "skip").length,
          blocked: entries.filter((entry) => entry.action === "blocked").length,
        },
      };
      return success;
    },

    async run(payload: { readonly batchId: string }): Promise<BatchRunResponse> {
      const batch = pending.get(payload.batchId);
      if (batch === undefined) {
        return failure("unknown-batch", "The batch plan is no longer available");
      }
      // A plan is one-shot; a retry always starts from a fresh dry run.
      pending.delete(payload.batchId);

      const entries: BatchRunEntry[] = [];
      for (const entry of batch.entries) {
        entries.push(await executeEntry(entry, batch));
      }

      const success: BatchRunSuccess = {
        ok: true,
        entries,
        summary: {
          total: entries.length,
          converted: entries.filter((entry) => entry.outcome === "converted").length,
          skipped: entries.filter((entry) => entry.outcome === "skipped").length,
          failed: entries.filter((entry) => entry.outcome === "failed").length,
        },
      };
      return success;
    },

    async planHistoryTrim(payload: HistoryTrimPlanPayload): Promise<HistoryTrimPlanResponse> {
      if (!Number.isSafeInteger(payload.maxDepth) || payload.maxDepth < 1) {
        return failure("batch-failed", "Maximum History depth must be a positive safe integer");
      }
      const chosen = await chooseDirectory(ports.dialogs);
      if (!chosen.ok) return chosen.refusal;
      const listed = listDirectory(ports.files, chosen.directory);
      if (!listed.ok) return listed.refusal;
      const sources = listed.names
        .filter(
          (name) => extensionOf(name) === documentExtension(DOCUMENT_FORMAT_IDS.opengeneProject),
        )
        .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
      if (sources.length > BATCH_LIMITS.maxEntries) {
        return failure(
          "batch-failed",
          `The folder contains ${String(sources.length)} project files; the limit is ${String(BATCH_LIMITS.maxEntries)}`,
        );
      }
      const batchId = ports.ids.batchId();
      const internals: PendingHistoryTrimEntry[] = [];
      const entries: HistoryTrimPlanEntry[] = [];
      for (const [index, sourceName] of sources.entries()) {
        let planned: {
          readonly internal: PendingHistoryTrimEntry;
          readonly visible: HistoryTrimPlanEntry;
        };
        try {
          planned = historyTrimPlanEntry(
            batchId,
            index,
            chosen.directory,
            sourceName,
            payload.maxDepth,
          );
        } catch {
          planned = blockedHistoryTrimPlanEntry(batchId, index, chosen.directory, sourceName);
        }
        internals.push(planned.internal);
        entries.push(planned.visible);
      }
      pendingHistoryTrimPlans.set(batchId, {
        batchId,
        maxDepth: payload.maxDepth,
        entries: internals,
      });
      const success: HistoryTrimPlanSuccess = {
        ok: true,
        batchId,
        maxDepth: payload.maxDepth,
        entries,
        summary: {
          total: entries.length,
          trim: entries.filter((entry) => entry.action === "trim").length,
          skip: entries.filter((entry) => entry.action === "skip").length,
          blocked: entries.filter((entry) => entry.action === "blocked").length,
        },
      };
      return success;
    },

    async saveSelectedHistoryTrim(
      payload: SaveSelectedHistoryTrimPayload,
    ): Promise<SaveSelectedHistoryTrimResponse> {
      const plan = pendingHistoryTrimPlans.get(payload.batchId);
      if (plan === undefined) {
        return failure("unknown-batch", "The History trim plan is no longer available");
      }
      const unique = new Set(payload.entryIds);
      if (unique.size !== payload.entryIds.length) {
        return failure("batch-failed", "The selected History trim entries must be unique");
      }
      const byId = new Map(plan.entries.map((entry) => [entry.entryId, entry]));
      const selected = payload.entryIds.map((entryId) => byId.get(entryId));
      if (selected.some((entry) => entry === undefined)) {
        return failure("batch-failed", "The selection contains an entry outside this plan");
      }
      pendingHistoryTrimPlans.delete(payload.batchId);
      const entries: SaveSelectedHistoryTrimEntry[] = [];
      for (const entry of selected) {
        if (entry === undefined) continue;
        entries.push(executeHistoryTrimEntrySafely(entry, plan.maxDepth));
      }
      const success: SaveSelectedHistoryTrimSuccess = {
        ok: true,
        entries,
        summary: {
          total: entries.length,
          trimmed: entries.filter((entry) => entry.outcome === "trimmed").length,
          skipped: entries.filter((entry) => entry.outcome === "skipped").length,
          failed: entries.filter((entry) => entry.outcome === "failed").length,
        },
      };
      return success;
    },
  };
}
