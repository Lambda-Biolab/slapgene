/**
 * Crash-safe save contract and autosave journal codec.
 *
 * The user's saved file is never opened for writing, truncated or removed. A
 * save writes a temporary sibling, fsyncs it, fsyncs the directory, then
 * atomically renames it over the target and fsyncs the directory again. A crash
 * before the rename leaves the old target untouched; a crash after the rename
 * leaves the complete new target. The desktop file service supplies the actual
 * filesystem calls through `DurableWritePort`.
 *
 * Autosave journals the canonical document and History graph beside the target
 * (`.sdna-journal`). On startup the desktop reads the journal and asks
 * `decideRecovery` whether to promote it into an unsaved session or discard it.
 * A journal is never written over the saved target and is removed only after a
 * save rename is durable or after an explicit discard.
 */
import {
  parseHistoryGraph,
  parseMoleculeDocument,
  rebaseDiagnostics,
  revisionSchema,
  stableJson,
  timestampSchema,
  type Diagnostic,
  type HistoryGraph,
  type MoleculeDocument,
  type Timestamp,
} from "@slapgene/core";
import * as z from "zod";

import { canonicalJsonBytes } from "./canonical-json.js";
import { crc32Hex } from "./crc32.js";
import { diagnostic, fail, succeed, warning, type CodecResult } from "./diagnostics.js";
import { historyFingerprint, reconcileNativePersistence } from "./project.js";

const RECOVERY_JOURNAL_SCHEMA_VERSION = 2 as const;
export const RECOVERY_JOURNAL_SUFFIX = ".sdna-journal";
export const RECOVERY_TEMPORARY_SUFFIX = ".tmp";
export const RECOVERY_JOURNAL_LIMITS = Object.freeze({
  maxJournalBytes: 64 * 1024 * 1024,
});

/**
 * Identity and content fingerprint of one file as actually observed. Path
 * strings alone are never an identity: symlink aliases resolve to the same
 * canonical path and hard-link aliases share the stable file id. A missing
 * stable id (`null`) is recorded honestly; replacement writes require one and
 * fail closed when the platform cannot provide it.
 */
export interface FileBinding {
  readonly canonicalPath: string;
  readonly fileId: string | null;
  readonly byteLength: number;
  readonly sha256: string;
}

export interface RecoveryJournalPayload {
  readonly documentId: string;
  /** Revision of the last saved file the journal is based on. */
  readonly baseRevision: number;
  /** Revision held by this journal. */
  readonly revision: number;
  readonly formatId: string;
  readonly createdAt: Timestamp;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
  /**
   * Exact identity and content fingerprint of the saved target this unsaved
   * journal is based on. Every journal carries it; recovery never promotes or
   * discards a journal without a matching target binding.
   */
  readonly targetBinding: FileBinding;
}

export interface RecoveryJournalRecord {
  readonly schemaVersion: typeof RECOVERY_JOURNAL_SCHEMA_VERSION;
  readonly payload: RecoveryJournalPayload;
  /** CRC-32 of canonical JSON of `payload`; corruption detection, not a MAC. */
  readonly checksum: string;
}

const fileBindingSchema = z
  .strictObject({
    canonicalPath: z.string().min(1).max(4096),
    fileId: z.string().min(1).max(256).nullable(),
    byteLength: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  })
  .readonly();

const payloadEnvelopeSchema = z
  .strictObject({
    documentId: z.string().min(1).max(256),
    baseRevision: revisionSchema,
    revision: revisionSchema,
    formatId: z.string().min(1).max(128),
    createdAt: timestampSchema,
    document: z.unknown(),
    history: z.unknown().nullable(),
    targetBinding: fileBindingSchema,
  })
  .readonly();

const journalEnvelopeSchema = z
  .strictObject({
    schemaVersion: z.literal(RECOVERY_JOURNAL_SCHEMA_VERSION),
    payload: payloadEnvelopeSchema,
    checksum: z.string().regex(/^[0-9a-f]{8}$/u),
  })
  .readonly();

/** Document identity and revision must agree with the envelope. */
function documentIssues(payload: RecoveryJournalPayload, issues: Diagnostic[]): void {
  const parsedDocument = parseMoleculeDocument(payload.document);
  if (!parsedDocument.ok) {
    issues.push(...rebaseDiagnostics(parsedDocument.diagnostics, "$.payload.document"));
    return;
  }
  if (parsedDocument.value.documentId !== payload.documentId) {
    issues.push(
      diagnostic(
        "recovery.document-id-mismatch",
        "$.payload.document.documentId",
        "Journal document ID does not match the document payload",
      ),
    );
  }
  if (parsedDocument.value.revision !== payload.revision) {
    issues.push(
      diagnostic(
        "recovery.revision-mismatch",
        "$.payload.document.revision",
        `Journal revision ${String(payload.revision)} does not match the document revision ${String(parsedDocument.value.revision)}`,
      ),
    );
  }
}

function appendHistorySnapshotIssues(
  history: HistoryGraph,
  document: unknown,
  issues: Diagnostic[],
): void {
  const currentState = history.states.find((state) => state.stateId === history.currentStateId);
  const snapshot =
    currentState?.kind === "snapshot" && currentState.availability === "available"
      ? currentState.document
      : null;
  if (snapshot === null) {
    issues.push(
      diagnostic(
        "recovery.history-snapshot-unavailable",
        "$.payload.history.currentStateId",
        "Journal history must expose a complete available current snapshot",
      ),
    );
    return;
  }
  const parsedDocument = parseMoleculeDocument(document);
  if (parsedDocument.ok && stableJson(snapshot) !== stableJson(parsedDocument.value)) {
    issues.push(
      diagnostic(
        "recovery.history-snapshot-mismatch",
        "$.payload.history.currentStateId",
        "Journal history current snapshot must equal the journaled document",
      ),
    );
  }
}

function historyIssues(payload: RecoveryJournalPayload, issues: Diagnostic[]): void {
  if (payload.history === null) {
    return;
  }
  const parsedHistory = parseHistoryGraph(payload.history);
  if (!parsedHistory.ok) {
    issues.push(...rebaseDiagnostics(parsedHistory.diagnostics, "$.payload.history"));
    return;
  }
  if (parsedHistory.value.documentId !== payload.documentId) {
    issues.push(
      diagnostic(
        "recovery.history-document-mismatch",
        "$.payload.history.documentId",
        "Journal history must belong to the journaled document",
      ),
    );
  }
  const current = parsedHistory.value.events.find(
    (event) => event.id === parsedHistory.value.currentEventId,
  );
  if (current !== undefined && current.revision !== payload.revision) {
    issues.push(
      diagnostic(
        "recovery.history-revision-mismatch",
        "$.payload.history.currentEventId",
        "Journal history current revision must equal the journal revision",
      ),
    );
  }
  appendHistorySnapshotIssues(parsedHistory.value, payload.document, issues);
}

function payloadIssues(payload: RecoveryJournalPayload): readonly Diagnostic[] {
  const issues: Diagnostic[] = [];
  if (!/^\S+$/u.test(payload.documentId) || payload.documentId.length > 256) {
    issues.push(
      diagnostic(
        "recovery.invalid-document-id",
        "$.payload.documentId",
        "Journal documentId must be a stable opaque token",
      ),
    );
  }
  if (payload.baseRevision > payload.revision) {
    issues.push(
      diagnostic(
        "recovery.base-after-revision",
        "$.payload.baseRevision",
        "Journal baseRevision cannot be newer than its revision",
      ),
    );
  }
  const binding = payload.targetBinding as FileBinding | undefined;
  if (binding === undefined) {
    issues.push(
      diagnostic(
        "recovery.missing-target-binding",
        "$.payload.targetBinding",
        "Journal must carry the exact saved-target binding",
      ),
    );
  } else {
    const parsedBinding = fileBindingSchema.safeParse(binding);
    if (!parsedBinding.success) {
      for (const issue of parsedBinding.error.issues) {
        const suffix = issue.path.length === 0 ? "" : `.${issue.path.map(String).join(".")}`;
        issues.push(
          diagnostic(
            "recovery.invalid-target-binding",
            `$.payload.targetBinding${suffix}`,
            issue.message,
          ),
        );
      }
    } else if (parsedBinding.data.canonicalPath.includes("\u0000")) {
      issues.push(
        diagnostic(
          "recovery.invalid-target-binding",
          "$.payload.targetBinding.canonicalPath",
          "Journal target canonical path must not contain NUL",
        ),
      );
    }
  }
  documentIssues(payload, issues);
  historyIssues(payload, issues);
  return issues;
}

/** Encode one journal record. The payload is validated before checksumming. */
export function encodeRecoveryJournal(payload: RecoveryJournalPayload): CodecResult<Uint8Array> {
  const issues = [...payloadIssues(payload)];
  const parsedTimestamp = timestampSchema.safeParse(payload.createdAt);
  if (!parsedTimestamp.success) {
    issues.push(
      diagnostic(
        "recovery.invalid-timestamp",
        "$.payload.createdAt",
        "Journal createdAt must be a UTC ISO-8601 timestamp ending in Z",
      ),
    );
  }
  if (issues.some((entry) => entry.severity === "error")) {
    return fail(issues);
  }
  const reconciled = reconcileNativePersistence(payload.document, payload.history, {
    phase: "write",
  });
  const normalizedPayload: RecoveryJournalPayload = reconciled.changed
    ? { ...payload, document: reconciled.document, history: reconciled.history }
    : payload;
  const checksum = crc32Hex(canonicalJsonBytes(normalizedPayload));
  const record: RecoveryJournalRecord = {
    schemaVersion: RECOVERY_JOURNAL_SCHEMA_VERSION,
    payload: normalizedPayload,
    checksum,
  };
  const bytes = canonicalJsonBytes(record);
  if (bytes.length > RECOVERY_JOURNAL_LIMITS.maxJournalBytes) {
    return fail([
      diagnostic(
        "recovery.journal-too-large",
        "$",
        `Journal is ${String(bytes.length)} bytes; the limit is ${String(RECOVERY_JOURNAL_LIMITS.maxJournalBytes)}`,
      ),
    ]);
  }
  return succeed(bytes, issues);
}

function reconcileDecodedJournalPayload(
  payload: RecoveryJournalPayload,
  storedChecksum: string,
):
  | {
      readonly ok: true;
      readonly payload: RecoveryJournalPayload;
      readonly checksum: string;
    }
  | { readonly ok: false; readonly diagnostics: readonly Diagnostic[] } {
  const reconciled = reconcileNativePersistence(payload.document, payload.history, {
    phase: "read",
    formatId: payload.formatId,
    targetBinding: payload.targetBinding,
  });
  if (!reconciled.changed) {
    return { ok: true, payload, checksum: storedChecksum };
  }
  const normalized: RecoveryJournalPayload = {
    ...payload,
    document: reconciled.document,
    history: reconciled.history,
  };
  const normalizedIssues = payloadIssues(normalized);
  if (normalizedIssues.some((entry) => entry.severity === "error")) {
    return { ok: false, diagnostics: normalizedIssues };
  }
  return {
    ok: true,
    payload: normalized,
    checksum: crc32Hex(canonicalJsonBytes(normalized)),
  };
}

/** Decode and validate one journal record. */
export function decodeRecoveryJournal(bytes: Uint8Array): CodecResult<RecoveryJournalRecord> {
  if (bytes.length === 0) {
    return fail([diagnostic("recovery.journal-empty", "$", "Journal file is empty")]);
  }
  if (bytes.length > RECOVERY_JOURNAL_LIMITS.maxJournalBytes) {
    return fail([
      diagnostic(
        "recovery.journal-too-large",
        "$",
        `Journal is ${String(bytes.length)} bytes; the limit is ${String(RECOVERY_JOURNAL_LIMITS.maxJournalBytes)}`,
      ),
    ]);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return fail([diagnostic("recovery.journal-invalid", "$", "Journal is not valid UTF-8 text")]);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch (error) {
    return fail([
      diagnostic(
        "recovery.journal-invalid",
        "$",
        `Journal is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      ),
    ]);
  }
  const parsed = journalEnvelopeSchema.safeParse(raw);
  if (!parsed.success) {
    return fail(
      parsed.error.issues.map((issue) =>
        diagnostic(
          "recovery.journal-invalid",
          issue.path.length === 0 ? "$" : `$.${issue.path.map(String).join(".")}`,
          issue.message,
        ),
      ),
    );
  }
  const payload = parsed.data.payload as RecoveryJournalPayload;
  const expected = crc32Hex(canonicalJsonBytes(payload));
  if (expected !== parsed.data.checksum) {
    return fail([
      diagnostic(
        "recovery.journal-checksum",
        "$.checksum",
        "Journal checksum does not match its payload; the record is torn or corrupted",
      ),
    ]);
  }
  const issues = payloadIssues(payload);
  if (issues.some((entry) => entry.severity === "error")) {
    return fail(issues);
  }
  const normalized = reconcileDecodedJournalPayload(payload, parsed.data.checksum);
  if (!normalized.ok) return fail(normalized.diagnostics);
  return succeed(
    {
      schemaVersion: RECOVERY_JOURNAL_SCHEMA_VERSION,
      payload: normalized.payload,
      checksum: normalized.checksum,
    },
    issues,
  );
}

/** Filesystem operations the desktop file service must provide. */
export interface DurableWritePort {
  writeFile(path: string, bytes: Uint8Array): void;
  fsyncFile(path: string): void;
  fsyncDirectory(directory: string): void;
  rename(from: string, to: string): void;
  remove(path: string): void;
  /**
   * Atomic no-replace link of a sibling temporary file to an absent target.
   * Optional so legacy byte ports keep compiling; new-target creation fails
   * closed when it is unavailable.
   */
  link?(from: string, to: string): void;
}

interface DurableWriteGuard {
  /** Runs after the temporary file and directory are durable, before commit. */
  readonly beforeCommit?: () => void;
  /** Runs after the atomic rename/link succeeds, before the final directory sync. */
  readonly afterCommit?: () => void;
  /** `create` commits without replacing an existing target. */
  readonly mode?: "replace" | "create";
}

export interface DurableWritePlan {
  readonly targetPath: string;
  readonly temporaryPath: string;
  readonly journalPath: string;
  /** Directory containing both target and temporary file. */
  readonly directory: string;
}

function parentDirectory(path: string): string {
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (slash < 0) {
    return ".";
  }
  if (slash === 0) {
    return path.slice(0, 1);
  }
  // A Windows drive-root target (C:\file or C:/file) is a sibling of the root
  // directory itself, not of the process's current directory on that drive.
  if (slash === 2 && path.charAt(1) === ":") {
    return path.slice(0, 3);
  }
  return path.slice(0, slash);
}

/**
 * Build the sibling paths for a durable save. `token` keeps concurrent writers
 * from sharing a temporary name; it must be a short filesystem-safe token.
 */
export function planDurableWrite(targetPath: string, token: string): CodecResult<DurableWritePlan> {
  if (targetPath.length === 0) {
    return fail([
      diagnostic("recovery.invalid-target", "$.targetPath", "Target path must not be empty"),
    ]);
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/u.test(token)) {
    return fail([
      diagnostic(
        "recovery.invalid-token",
        "$.token",
        "Temporary-file token must be 1-64 characters of A-Z, a-z, 0-9, dot, underscore or hyphen",
      ),
    ]);
  }
  return succeed({
    targetPath,
    temporaryPath: `${targetPath}.${token}${RECOVERY_TEMPORARY_SUFFIX}`,
    journalPath: `${targetPath}${RECOVERY_JOURNAL_SUFFIX}`,
    directory: parentDirectory(targetPath),
  });
}

/** Ordered steps of a durable file replacement. */
export const DURABLE_WRITE_STEPS = Object.freeze([
  "write-temporary",
  "fsync-temporary",
  "fsync-directory",
  "rename-temporary-over-target",
  "fsync-directory-after-rename",
] as const);

/**
 * Replace the target atomically. The target is never opened, truncated or
 * removed; only the final rename changes the visible bytes.
 */
export function executeDurableWrite(
  port: DurableWritePort,
  plan: DurableWritePlan,
  bytes: Uint8Array,
  guard: DurableWriteGuard = {},
): void {
  port.writeFile(plan.temporaryPath, bytes);
  port.fsyncFile(plan.temporaryPath);
  port.fsyncDirectory(plan.directory);
  guard.beforeCommit?.();
  if (guard.mode === "create") {
    if (typeof port.link !== "function") {
      throw new Error(
        "This filesystem cannot create a new target without replacing an existing one",
      );
    }
    port.link(plan.temporaryPath, plan.targetPath);
    guard.afterCommit?.();
    port.fsyncDirectory(plan.directory);
    port.remove(plan.temporaryPath);
    port.fsyncDirectory(plan.directory);
    return;
  }
  port.rename(plan.temporaryPath, plan.targetPath);
  guard.afterCommit?.();
  port.fsyncDirectory(plan.directory);
}

/** Ordered steps of a journal commit. */
export const JOURNAL_WRITE_STEPS = Object.freeze([
  "write-temporary",
  "fsync-temporary",
  "fsync-directory",
  "rename-temporary-over-journal",
  "fsync-directory-after-rename",
] as const);

/** Commit a journal record beside the target. The saved target is untouched. */
export function executeJournalWrite(
  port: DurableWritePort,
  plan: DurableWritePlan,
  journalBytes: Uint8Array,
): void {
  port.writeFile(plan.temporaryPath, journalBytes);
  port.fsyncFile(plan.temporaryPath);
  port.fsyncDirectory(plan.directory);
  port.rename(plan.temporaryPath, plan.journalPath);
  port.fsyncDirectory(plan.directory);
}

/** Remove the journal after the save rename is durable or after a discard. */
export function executeJournalDiscard(port: DurableWritePort, plan: DurableWritePlan): void {
  port.remove(plan.journalPath);
  port.fsyncDirectory(plan.directory);
}

/**
 * Documented autosave/restore decision record. The desktop reads this as data
 * and must not invent additional promotion rules.
 */
export const RECOVERY_CONTRACT = Object.freeze({
  journalPath: "<target>" + RECOVERY_JOURNAL_SUFFIX,
  temporaryPath: "<target>.<token>" + RECOVERY_TEMPORARY_SUFFIX,
  journaled: Object.freeze([
    "documentId, baseRevision and revision",
    "complete canonical MoleculeDocument (bases, features, primers, translations, edit markers, methylation, metadata, provenance)",
    "validated HistoryGraph or null",
    "formatId, createdAt and exact saved-target identity/fingerprint binding",
  ]),
  promotion: Object.freeze([
    "The journal is valid, its exact target binding still matches the saved target (or the target is missing), and its revision is newer than the saved revision.",
    "At the same molecular revision, a known validated saved target History graph with a different fingerprint from the journal is unsaved History eligible for promotion.",
    "A missing or invalid saved target History baseline refuses rather than promoting the journal.",
    "Promotion loads the journaled state into the session as an unsaved document; it never overwrites the saved file.",
  ]),
  discard: Object.freeze([
    "No journal exists.",
    "The journal fails checksum/schema/document validation.",
    "The journal belongs to another document.",
    "The saved revision is newer than the journal revision.",
    "The saved revision equals the journal revision and the saved History fingerprint matches the journal.",
    "The saved revision has advanced past the journal baseRevision (the journal is superseded).",
    "The user explicitly discards the recovered state.",
  ]),
  invariants: Object.freeze([
    "The saved target is never opened for writing, truncated or removed.",
    "A temporary file is always a sibling of the target in the same directory.",
    "The file is fsynced before rename and the directory is fsynced after rename.",
    "A crash before rename leaves the previous target intact; a crash after rename leaves the complete new target.",
    "The journal is removed only after a durable save rename or an explicit discard.",
  ]),
});

type RecoveryAction = "promote" | "discard" | "refuse";

/**
 * Saved target baseline. The History baseline is required: a validated graph or
 * its canonical fingerprint, with `null` meaning no History. Omitting both is
 * not a no-History shortcut and fails closed at equal molecular revision.
 */
export type RecoverySavedState =
  | {
      readonly documentId: string;
      readonly revision: number;
      /** Validated History graph of the saved target; `null` means no History. */
      readonly history: HistoryGraph | null;
      /** Optional consistency digest of `history`; `null` means no History. */
      readonly historyFingerprint?: string | null;
    }
  | {
      readonly documentId: string;
      readonly revision: number;
      readonly history?: undefined;
      /** Canonical History fingerprint of the saved target; `null` means no History. */
      readonly historyFingerprint: string | null;
    };

/**
 * Distinguishes a missing target from an unreadable, invalid or changed one.
 * `present` carries the binding of the bytes actually parsed for `saved`.
 */
export type RecoveryTargetState =
  | { readonly status: "missing" }
  | { readonly status: "unreadable"; readonly message?: string }
  | { readonly status: "invalid"; readonly message?: string }
  | { readonly status: "present"; readonly binding: FileBinding };

/** True when two bindings identify the same aliases or bytes. */
export function fileBindingsEqual(left: FileBinding, right: FileBinding): boolean {
  if (left.fileId !== null && right.fileId !== null) {
    if (left.fileId !== right.fileId) return false;
  } else if (left.canonicalPath !== right.canonicalPath) {
    return false;
  }
  return (
    left.canonicalPath === right.canonicalPath &&
    left.byteLength === right.byteLength &&
    left.sha256 === right.sha256
  );
}

/** True when two bindings name the same underlying file through any alias. */
export function fileBindingsAlias(left: FileBinding, right: FileBinding): boolean {
  if (left.fileId !== null && right.fileId !== null && left.fileId === right.fileId) {
    return true;
  }
  return left.canonicalPath === right.canonicalPath;
}

export interface RecoveryDecision {
  readonly action: RecoveryAction;
  readonly reason:
    | "no-journal"
    | "invalid-journal"
    | "document-mismatch"
    | "already-saved"
    | "superseded"
    | "target-missing"
    | "target-unreadable"
    | "target-invalid"
    | "target-changed"
    | "newer-unsaved";
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Decide whether a startup recovery journal should be promoted or discarded.
 * The saved state is the state read from the target file, or `null` when the
 * target is missing or unreadable.
 */
const TARGET_DECISIONS: Readonly<
  Record<Exclude<RecoveryTargetState["status"], "present">, RecoveryDecision>
> = Object.freeze({
  missing: {
    action: "promote",
    reason: "target-missing",
    diagnostics: [
      warning(
        "recovery.target-missing",
        "$.saved",
        "The saved target is missing; the journal is the only recoverable state",
      ),
    ],
  },
  unreadable: {
    action: "refuse",
    reason: "target-unreadable",
    diagnostics: [
      warning(
        "recovery.target-unreadable",
        "$.saved",
        "The saved target could not be read; the journal is preserved and neither promoted nor discarded",
      ),
    ],
  },
  invalid: {
    action: "refuse",
    reason: "target-invalid",
    diagnostics: [
      warning(
        "recovery.target-invalid",
        "$.saved",
        "The saved target is invalid; the journal is preserved and neither promoted nor discarded",
      ),
    ],
  },
});

function targetDecision(
  payload: RecoveryJournalPayload,
  target: RecoveryTargetState | undefined,
): RecoveryDecision | null {
  if (target === undefined) return TARGET_DECISIONS.unreadable;
  if (target.status !== "present") return TARGET_DECISIONS[target.status];
  if (!fileBindingsEqual(payload.targetBinding, target.binding)) {
    return {
      action: "refuse",
      reason: "target-changed",
      diagnostics: [
        warning(
          "recovery.target-changed",
          "$.saved",
          "The saved target changed since the journal was bound; the stale journal is preserved and neither promoted nor discarded",
        ),
      ],
    };
  }
  return null;
}

function hexDigest(value: string): boolean {
  return /^[0-9a-f]{64}$/u.test(value);
}

function validatedSavedHistoryDigest(history: HistoryGraph | null): string | null | undefined {
  if (history === null) {
    return null;
  }
  const parsed = parseHistoryGraph(history);
  return parsed.ok ? historyFingerprint(parsed.value) : undefined;
}

function validatedStoredFingerprint(value: string | null): string | null | undefined {
  if (value === null) {
    return null;
  }
  return hexDigest(value) ? value : undefined;
}

function mergedBaselineDigest(
  historyPresent: boolean,
  historyDigest: string | null | undefined,
  fingerprintPresent: boolean,
  fingerprintDigest: string | null | undefined,
): string | null | undefined {
  if (
    (historyPresent && historyDigest === undefined) ||
    (fingerprintPresent && fingerprintDigest === undefined)
  ) {
    return undefined;
  }
  if (historyDigest !== undefined && fingerprintDigest !== undefined) {
    return historyDigest === fingerprintDigest ? historyDigest : undefined;
  }
  if (historyDigest !== undefined) {
    return historyDigest;
  }
  return fingerprintDigest;
}

function savedTargetHistoryFingerprint(saved: RecoverySavedState): string | null | undefined {
  const history = saved.history;
  const fingerprint = saved.historyFingerprint;
  return mergedBaselineDigest(
    history !== undefined,
    history === undefined ? undefined : validatedSavedHistoryDigest(history),
    fingerprint !== undefined,
    fingerprint === undefined ? undefined : validatedStoredFingerprint(fingerprint),
  );
}

function sameRevisionHistoryDecision(
  payload: RecoveryJournalPayload,
  saved: RecoverySavedState,
): RecoveryDecision {
  const savedFingerprint = savedTargetHistoryFingerprint(saved);
  if (savedFingerprint === undefined) {
    return {
      action: "refuse",
      reason: "target-invalid",
      diagnostics: [
        warning(
          "recovery.saved-history-unavailable",
          "$.saved.history",
          "The saved target History baseline is missing or invalid; the journal is preserved and neither promoted nor discarded",
        ),
      ],
    };
  }
  const journalFingerprint = historyFingerprint(payload.history);
  if (savedFingerprint === journalFingerprint) {
    return { action: "discard", reason: "already-saved", diagnostics: [] };
  }
  return { action: "promote", reason: "newer-unsaved", diagnostics: [] };
}

function shouldDiscardAsSuperseded(
  payload: RecoveryJournalPayload,
  saved: RecoverySavedState,
): boolean {
  return payload.revision > saved.revision && payload.baseRevision < saved.revision;
}

export function decideRecovery(input: {
  readonly journalBytes: Uint8Array | null;
  readonly saved: RecoverySavedState | null;
  /** Observed target state; missing/unreadable/invalid/changed are distinct. */
  readonly target: RecoveryTargetState;
}): RecoveryDecision {
  if (input.journalBytes === null) {
    return { action: "discard", reason: "no-journal", diagnostics: [] };
  }
  const decoded = decodeRecoveryJournal(input.journalBytes);
  if (!decoded.ok) {
    return {
      action: "discard",
      reason: "invalid-journal",
      diagnostics: decoded.diagnostics,
    };
  }
  const payload = decoded.value.payload;
  const refused = targetDecision(payload, input.target);
  if (refused !== null) return refused;
  if (input.saved === null) {
    return TARGET_DECISIONS.missing;
  }
  if (payload.documentId !== input.saved.documentId) {
    return {
      action: "discard",
      reason: "document-mismatch",
      diagnostics: [
        diagnostic(
          "recovery.document-mismatch",
          "$.payload.documentId",
          "Journal belongs to a different document than the saved target",
        ),
      ],
    };
  }
  if (payload.revision < input.saved.revision) {
    return {
      action: "discard",
      reason: "already-saved",
      diagnostics: [],
    };
  }
  if (payload.revision === input.saved.revision) {
    return sameRevisionHistoryDecision(payload, input.saved);
  }
  if (shouldDiscardAsSuperseded(payload, input.saved)) {
    return {
      action: "discard",
      reason: "superseded",
      diagnostics: [],
    };
  }
  return {
    action: "promote",
    reason: "newer-unsaved",
    diagnostics:
      payload.baseRevision > input.saved.revision
        ? [
            warning(
              "recovery.base-ahead-of-saved",
              "$.payload.baseRevision",
              "The journal base is newer than the saved file; the user may still discard the recovered state",
            ),
          ]
        : [],
  };
}
