/**
 * Shared guarded-write boundary for every user-visible file writer in Main.
 *
 * The filesystem stage still uses the formats durable-write contract: a sibling
 * temporary file, file fsync, directory fsync, atomic commit and a final
 * directory fsync. On top of that this module owns the safety identity rules:
 *
 * - A source binding is captured from the bytes actually read and includes the
 *   canonical path, stable file identity, byte length and SHA-256 fingerprint.
 * - A normal Save may replace only the session's exact source binding.
 * - A new Save As/export target must be absent at commit; replacing an existing
 *   dialog-selected target is authorized only against the binding observed at
 *   selection time. Batch outputs never replace an existing target.
 * - Every check runs under a Main-process per-target lock and is repeated after
 *   the temporary bytes are durable and immediately before the atomic commit.
 * - New targets use an atomic no-replace link commit, or are refused when the
 *   filesystem cannot preserve absence.
 * - A successful commit returns the refreshed target binding; a failed or
 *   refused write throws `GuardedWriteError` and leaves the target untouched
 *   whenever the failure happens before the commit point.
 *
 * The lock serializes cooperating writes routed through this Main process. A
 * non-cooperating external process can still race after the final check; this
 * is not a global compare-and-swap and no platform claim is made beyond the
 * operations the filesystem exposes.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  executeDurableWrite,
  fileBindingsAlias,
  fileBindingsEqual,
  planDurableWrite,
  type DurableWritePlan,
  type DurableWritePort,
  type FileBinding,
} from "@slapgene/formats";

export type { FileBinding };

/** Result of reading a file for a source baseline or target observation. */
export type FileCapture =
  | { readonly status: "captured"; readonly bytes: Uint8Array; readonly binding: FileBinding }
  | { readonly status: "missing" }
  | { readonly status: "unreadable"; readonly message?: string }
  | { readonly status: "invalid"; readonly message?: string };

/** Result of observing one target path immediately before or after a write. */
export type TargetObservation =
  | { readonly status: "absent"; readonly canonicalPath: string }
  | { readonly status: "present"; readonly binding: FileBinding }
  | { readonly status: "unreadable"; readonly message?: string }
  | { readonly status: "invalid"; readonly message?: string };

/**
 * Path identity without reading or hashing the file's bytes. Used to focus an
 * already-open session through a symlink or hard-link alias without a full read.
 */
export type TargetIdentity =
  | { readonly status: "absent"; readonly canonicalPath: string }
  | {
      readonly status: "present";
      readonly canonicalPath: string;
      readonly fileId: string | null;
    }
  | { readonly status: "unreadable"; readonly message?: string }
  | { readonly status: "invalid"; readonly message?: string };

/**
 * Filesystem surface the shared guard needs. Node supplies the production port;
 * unit tests supply an in-memory implementation with explicit identities.
 */
export interface GuardedWritePort extends DurableWritePort {
  /** Read bytes and identity from the same opened file description. */
  captureFile(path: string): FileCapture;
  /** Observe a target path without replacing it. */
  observeTarget(path: string): TargetObservation;
  /**
   * Metadata-only path identity observation. Optional for test ports; when
   * absent, callers that only need identity fall back to `observeTarget`.
   */
  observeIdentity?(path: string): TargetIdentity;
  /** Atomically link a sibling temporary file to an absent target (`EEXIST` if taken). */
  link(from: string, to: string): void;
}

/** Filesystem surface a tabular export handler needs. */
export interface ExportFilePort extends GuardedWritePort {
  /** Byte size, or null when the path does not exist. */
  statSize(targetPath: string): number | null;
}

/** Asynchronous twin of `GuardedWritePort`, for handlers over `node:fs/promises`. */
export interface AsyncDurableWritePort {
  writeFile(targetPath: string, bytes: Uint8Array): Promise<void>;
  fsyncFile(targetPath: string): Promise<void>;
  fsyncDirectory(directory: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(targetPath: string): Promise<void>;
  link(from: string, to: string): Promise<void>;
  captureFile(targetPath: string): Promise<FileCapture>;
  observeTarget(targetPath: string): Promise<TargetObservation>;
}

/** A typed refusal raised by the shared write boundary. */
type GuardedWriteRefusalCode =
  | "target-missing"
  | "target-changed"
  | "target-present"
  | "target-unreadable"
  | "target-invalid"
  | "target-aliased"
  | "identity-unavailable"
  | "unsupported-commit"
  | "write-busy"
  | "write-failed"
  | "commit-uncertain";

export class GuardedWriteError extends Error {
  readonly code: GuardedWriteRefusalCode;
  readonly uncertain: boolean;

  constructor(code: GuardedWriteRefusalCode, message: string, uncertain = false) {
    super(message);
    this.name = "GuardedWriteError";
    this.code = code;
    this.uncertain = uncertain;
  }
}

type WriteIntent =
  | "save"
  | "save-as"
  | "export-document"
  | "export-tabular"
  | "batch"
  | "history-text"
  | "history-pdf"
  | "recovery"
  | "internal";

/** Explicit target authorization produced when a target is chosen. */
export type TargetAuthorization =
  | {
      readonly mode: "create";
      readonly targetPath: string;
      readonly canonicalPath: string;
      readonly intent: WriteIntent;
      readonly forbiddenAliases: readonly FileBinding[];
    }
  | {
      readonly mode: "replace";
      readonly targetPath: string;
      readonly expected: FileBinding;
      readonly intent: WriteIntent;
      readonly forbiddenAliases: readonly FileBinding[];
    };

type TargetAuthorizationResult =
  | { readonly ok: true; readonly authorization: TargetAuthorization }
  | { readonly ok: false; readonly error: GuardedWriteError };

type GuardedWriteResult =
  | { readonly ok: true; readonly binding: FileBinding }
  | { readonly ok: false; readonly error: GuardedWriteError };

type WriteOptions = {
  readonly authorization?: TargetAuthorization;
  readonly intent?: WriteIntent;
  readonly forbiddenAliases?: readonly FileBinding[];
  readonly selectionEpoch?: number;
};

function fingerprintBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Build a binding for bytes from a byte port (used by the Node and test ports). */
export function bindingForBytes(
  canonicalPath: string,
  fileId: string | null,
  bytes: Uint8Array,
): FileBinding {
  return {
    canonicalPath,
    fileId,
    byteLength: bytes.byteLength,
    sha256: fingerprintBytes(bytes),
  };
}

function refusalResult(error: GuardedWriteError): {
  readonly ok: false;
  readonly error: GuardedWriteError;
} {
  return { ok: false, error };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : "";
}

function isAlreadyExists(error: unknown): boolean {
  return errorCode(error) === "EEXIST";
}

function isUnsupportedLinkError(error: unknown): boolean {
  return ["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"].includes(errorCode(error));
}

/** Whether an observation or binding aliases any forbidden active source. */
function aliasesForbidden(
  binding: FileBinding | null,
  canonicalPath: string | null,
  forbidden: readonly FileBinding[],
): boolean {
  return forbidden.some((source) => {
    if (binding !== null && fileBindingsAlias(binding, source)) return true;
    return canonicalPath !== null && canonicalPath === source.canonicalPath;
  });
}

function createAuthorization(
  observation: Extract<TargetObservation, { readonly status: "absent" }>,
  targetPath: string,
  intent: WriteIntent,
  forbiddenAliases: readonly FileBinding[],
): TargetAuthorizationResult {
  if (aliasesForbidden(null, observation.canonicalPath, forbiddenAliases)) {
    return refusalResult(
      new GuardedWriteError("target-aliased", "The target path aliases an active source file"),
    );
  }
  return {
    ok: true,
    authorization: {
      mode: "create",
      targetPath,
      canonicalPath: observation.canonicalPath,
      intent,
      forbiddenAliases,
    },
  };
}

/** Serialize writes to the same canonical target inside Main. */
const activeTargetLocks = new Set<string>();
const pendingAsyncLocks = new Set<string>();

/**
 * Cooperative in-process commit generations. A dialog-authorized operation
 * records the current generation before awaiting the dialog; if another Main
 * write committed the same canonical target while that dialog was open, the
 * later authorization is refused instead of overwriting the concurrent winner.
 */
let writeEpoch = 0;
const targetCommitEpochs = new Map<string, number>();

export function currentWriteEpoch(): number {
  return writeEpoch;
}

function committedDuringSelection(canonicalPath: string, sinceEpoch: number | undefined): boolean {
  if (sinceEpoch === undefined) return false;
  const committed = targetCommitEpochs.get(canonicalPath);
  return committed !== undefined && committed > sinceEpoch;
}

function recordCommittedTarget(authorization: TargetAuthorization, observed: FileBinding): void {
  writeEpoch += 1;
  if (authorization.mode === "create") {
    targetCommitEpochs.set(authorization.canonicalPath, writeEpoch);
  } else {
    targetCommitEpochs.set(authorization.expected.canonicalPath, writeEpoch);
  }
  targetCommitEpochs.set(observed.canonicalPath, writeEpoch);
}

function lockKeysFor(authorization: TargetAuthorization): readonly string[] {
  const keys = new Set<string>();
  const canonicalPath =
    authorization.mode === "create"
      ? authorization.canonicalPath
      : authorization.expected.canonicalPath;
  keys.add(`path:${canonicalPath}`);
  if (authorization.mode === "replace" && authorization.expected.fileId !== null) {
    keys.add(`file:${authorization.expected.fileId}`);
  }
  return [...keys];
}

function withTargetLock<T>(authorization: TargetAuthorization, task: () => T): T {
  const keys = lockKeysFor(authorization);
  if (keys.some((key) => activeTargetLocks.has(key) || pendingAsyncLocks.has(key))) {
    throw new GuardedWriteError(
      "write-busy",
      "Another write to this target is already in progress",
    );
  }
  for (const key of keys) activeTargetLocks.add(key);
  try {
    return task();
  } finally {
    for (const key of keys) activeTargetLocks.delete(key);
  }
}

function observationRefusal(
  observation: TargetObservation,
  stage: "preflight" | "commit",
): GuardedWriteError | null {
  const suffix = stage === "commit" ? " before commit" : "";
  if (observation.status === "unreadable") {
    return new GuardedWriteError("target-unreadable", `The target file could not be read${suffix}`);
  }
  if (observation.status === "invalid") {
    return new GuardedWriteError("target-invalid", `The target path is not a valid file${suffix}`);
  }
  return null;
}

function createObservationRefusal(
  observation: TargetObservation,
  authorization: Extract<TargetAuthorization, { readonly mode: "create" }>,
): GuardedWriteError | null {
  if (observation.status === "present") {
    return new GuardedWriteError(
      "target-present",
      "The new target already exists; no existing file was overwritten",
    );
  }
  if (observation.status !== "absent") return null;
  if (aliasesForbidden(null, observation.canonicalPath, authorization.forbiddenAliases)) {
    return new GuardedWriteError("target-aliased", "The target path aliases an active source file");
  }
  if (observation.canonicalPath !== authorization.canonicalPath) {
    return new GuardedWriteError(
      "target-changed",
      "The target path identity changed before commit",
    );
  }
  return null;
}

function replaceObservationRefusal(
  observation: TargetObservation,
  authorization: Extract<TargetAuthorization, { readonly mode: "replace" }>,
): GuardedWriteError | null {
  if (authorization.expected.fileId === null) {
    return new GuardedWriteError(
      "identity-unavailable",
      "The authorized target has no stable file identity; refusing replacement",
    );
  }
  if (observation.status === "absent") {
    return new GuardedWriteError(
      "target-missing",
      "The authorized target no longer exists; refusing to create or replace it",
    );
  }
  if (observation.status !== "present") return null;
  if (observation.binding.fileId === null) {
    return new GuardedWriteError(
      "identity-unavailable",
      "The target has no stable file identity; refusing replacement",
    );
  }
  if (aliasesForbidden(observation.binding, null, authorization.forbiddenAliases)) {
    return new GuardedWriteError(
      "target-aliased",
      "The target aliases an active source file; it may never be overwritten",
    );
  }
  if (!fileBindingsEqual(observation.binding, authorization.expected)) {
    return new GuardedWriteError(
      "target-changed",
      "The target changed after it was authorized; no file was overwritten",
    );
  }
  return null;
}

/** Refusal for a target observation that does not match the authorization. */
function checkObservation(
  observation: TargetObservation,
  authorization: TargetAuthorization,
  stage: "preflight" | "commit",
): GuardedWriteError | null {
  const basic = observationRefusal(observation, stage);
  if (basic !== null) return basic;
  return authorization.mode === "create"
    ? createObservationRefusal(observation, authorization)
    : replaceObservationRefusal(observation, authorization);
}

/**
 * Authorize a target chosen through a user Save As/export dialog. An absent
 * target must stay absent through commit; an existing selected target is bound
 * to the exact identity and fingerprint observed at selection time.
 */
function authorizeFromObservation(
  observation: TargetObservation,
  targetPath: string,
  intent: WriteIntent,
  forbiddenAliases: readonly FileBinding[],
  selectionEpoch: number | undefined,
): TargetAuthorizationResult {
  const observedPath =
    observation.status === "absent"
      ? observation.canonicalPath
      : observation.status === "present"
        ? observation.binding.canonicalPath
        : null;
  if (observedPath !== null && committedDuringSelection(observedPath, selectionEpoch)) {
    return refusalResult(
      new GuardedWriteError(
        "target-changed",
        "Another write changed the target while the dialog was open; no file was overwritten",
      ),
    );
  }
  if (observation.status === "absent") {
    return createAuthorization(observation, targetPath, intent, forbiddenAliases);
  }
  if (observation.status === "unreadable") {
    return refusalResult(
      new GuardedWriteError("target-unreadable", "The selected target could not be read"),
    );
  }
  if (observation.status === "invalid") {
    return refusalResult(
      new GuardedWriteError("target-invalid", "The selected target is not a valid file"),
    );
  }
  if (observation.binding.fileId === null) {
    return refusalResult(
      new GuardedWriteError(
        "identity-unavailable",
        "The selected target has no stable file identity; refusing replacement",
      ),
    );
  }
  if (aliasesForbidden(observation.binding, null, forbiddenAliases)) {
    return refusalResult(
      new GuardedWriteError("target-aliased", "The selected target aliases an active source file"),
    );
  }
  return {
    ok: true,
    authorization: {
      mode: "replace",
      targetPath,
      expected: observation.binding,
      intent,
      forbiddenAliases,
    },
  };
}

export function authorizeDialogTarget(
  files: GuardedWritePort,
  targetPath: string,
  intent: WriteIntent,
  forbiddenAliases: readonly FileBinding[] = [],
  options: { readonly selectionEpoch?: number } = {},
): TargetAuthorizationResult {
  return authorizeFromObservation(
    files.observeTarget(targetPath),
    targetPath,
    intent,
    forbiddenAliases,
    options.selectionEpoch,
  );
}

/** Async counterpart of dialog authorization. */
async function authorizeDialogTargetAsync(
  files: AsyncDurableWritePort,
  targetPath: string,
  intent: WriteIntent,
  forbiddenAliases: readonly FileBinding[] = [],
  options: { readonly selectionEpoch?: number } = {},
): Promise<TargetAuthorizationResult> {
  return authorizeFromObservation(
    await files.observeTarget(targetPath),
    targetPath,
    intent,
    forbiddenAliases,
    options.selectionEpoch,
  );
}

/** Authorize a normal Save only against the session's exact source binding. */
export function authorizeSessionTarget(
  targetPath: string,
  sourceBinding: FileBinding,
  intent: WriteIntent = "save",
  forbiddenAliases: readonly FileBinding[] = [],
): TargetAuthorization {
  return {
    mode: "replace",
    targetPath,
    expected: sourceBinding,
    intent,
    forbiddenAliases,
  };
}

/** Authorize a new output that must not exist. */
export function authorizeNewTarget(
  files: GuardedWritePort,
  targetPath: string,
  intent: WriteIntent,
  forbiddenAliases: readonly FileBinding[] = [],
): TargetAuthorizationResult {
  const observation = files.observeTarget(targetPath);
  if (observation.status === "absent") {
    return createAuthorization(observation, targetPath, intent, forbiddenAliases);
  }
  if (observation.status === "present") {
    return refusalResult(
      new GuardedWriteError(
        "target-present",
        "The output target already exists; it is not replaced",
      ),
    );
  }
  if (observation.status === "unreadable") {
    return refusalResult(
      new GuardedWriteError("target-unreadable", "The output target could not be inspected"),
    );
  }
  return refusalResult(
    new GuardedWriteError("target-invalid", "The output target is not a valid file path"),
  );
}

function planWrite(targetPath: string): DurableWritePlan {
  const planned = planDurableWrite(targetPath, randomUUID().replace(/-/gu, ""));
  if (!planned.ok) {
    throw new GuardedWriteError(
      "write-failed",
      `Could not plan a durable write: ${planned.diagnostics[0]?.message ?? "unknown"}`,
    );
  }
  return planned.value;
}

function cleanupTemporary(files: GuardedWritePort, temporaryPath: string): void {
  try {
    files.remove(temporaryPath);
  } catch {
    // The temporary file may not exist; the caller's refusal is the outcome.
  }
}

async function cleanupTemporaryAsync(
  files: AsyncDurableWritePort,
  temporaryPath: string,
): Promise<void> {
  try {
    await files.remove(temporaryPath);
  } catch {
    // The temporary file may not exist; the caller's refusal is the outcome.
  }
}

function unsupportedCommitError(): GuardedWriteError {
  return new GuardedWriteError(
    "unsupported-commit",
    "This filesystem cannot create a new target without replacing an existing one",
  );
}

function verifyCommittedTarget(
  observed: TargetObservation,
  bytes: Uint8Array,
  authorization: TargetAuthorization,
): GuardedWriteResult {
  if (observed.status !== "present") {
    return refusalResult(
      new GuardedWriteError(
        "commit-uncertain",
        "The committed target could not be observed for its refreshed binding",
        true,
      ),
    );
  }
  if (
    observed.binding.byteLength !== bytes.byteLength ||
    observed.binding.sha256 !== fingerprintBytes(bytes)
  ) {
    return refusalResult(
      new GuardedWriteError(
        "commit-uncertain",
        "The committed target does not match the bytes written",
        true,
      ),
    );
  }
  recordCommittedTarget(authorization, observed.binding);
  return { ok: true, binding: observed.binding };
}

interface CommitStage {
  attempted: boolean;
  applied: boolean;
}

function mapSyncCommitFailure(
  files: GuardedWritePort,
  authorization: TargetAuthorization,
  plan: DurableWritePlan,
  error: unknown,
  stage: CommitStage,
): GuardedWriteError {
  cleanupTemporary(files, plan.temporaryPath);
  if (error instanceof GuardedWriteError) return error;
  if (stage.applied) {
    return new GuardedWriteError(
      "commit-uncertain",
      "The new bytes were committed but durable completion could not be confirmed",
      true,
    );
  }
  if (isAlreadyExists(error)) {
    return new GuardedWriteError(
      "target-present",
      "The new target appeared before commit; no existing file was overwritten",
    );
  }
  if (
    stage.attempted &&
    authorization.mode === "create" &&
    (typeof files.link !== "function" || isUnsupportedLinkError(error))
  ) {
    return unsupportedCommitError();
  }
  return new GuardedWriteError(
    "write-failed",
    `The file could not be written: ${errorMessage(error)}`,
  );
}

async function mapAsyncCommitFailure(
  files: AsyncDurableWritePort,
  authorization: TargetAuthorization,
  plan: DurableWritePlan,
  error: unknown,
  stage: CommitStage,
): Promise<GuardedWriteError> {
  await cleanupTemporaryAsync(files, plan.temporaryPath);
  if (error instanceof GuardedWriteError) return error;
  if (stage.applied) {
    return new GuardedWriteError(
      "commit-uncertain",
      "The new bytes were committed but durable completion could not be confirmed",
      true,
    );
  }
  if (isAlreadyExists(error)) {
    return new GuardedWriteError(
      "target-present",
      "The new target appeared before commit; no existing file was overwritten",
    );
  }
  if (stage.attempted && authorization.mode === "create" && isUnsupportedLinkError(error)) {
    return unsupportedCommitError();
  }
  return new GuardedWriteError(
    "write-failed",
    `The file could not be written: ${errorMessage(error)}`,
  );
}

function executeGuardedCommitSync(
  files: GuardedWritePort,
  authorization: TargetAuthorization,
  plan: DurableWritePlan,
  bytes: Uint8Array,
): GuardedWriteError | null {
  const stage: CommitStage = { attempted: false, applied: false };
  try {
    executeDurableWrite(files, plan, bytes, {
      mode: authorization.mode === "create" ? "create" : "replace",
      beforeCommit: () => {
        const refusal = checkObservation(
          files.observeTarget(authorization.targetPath),
          authorization,
          "commit",
        );
        if (refusal !== null) throw refusal;
        stage.attempted = true;
      },
      afterCommit: () => {
        stage.applied = true;
      },
    });
    return null;
  } catch (error) {
    return mapSyncCommitFailure(files, authorization, plan, error, stage);
  }
}

async function executeGuardedCommitAsync(
  files: AsyncDurableWritePort,
  authorization: TargetAuthorization,
  plan: DurableWritePlan,
  bytes: Uint8Array,
): Promise<GuardedWriteError | null> {
  const stage: CommitStage = { attempted: false, applied: false };
  try {
    await files.writeFile(plan.temporaryPath, bytes);
    await files.fsyncFile(plan.temporaryPath);
    await files.fsyncDirectory(plan.directory);
    const refusal = checkObservation(
      await files.observeTarget(authorization.targetPath),
      authorization,
      "commit",
    );
    if (refusal !== null) throw refusal;
    stage.attempted = true;
    if (authorization.mode === "create") {
      await files.link(plan.temporaryPath, plan.targetPath);
      stage.applied = true;
      await files.fsyncDirectory(plan.directory);
      await files.remove(plan.temporaryPath);
      await files.fsyncDirectory(plan.directory);
    } else {
      await files.rename(plan.temporaryPath, plan.targetPath);
      stage.applied = true;
      await files.fsyncDirectory(plan.directory);
    }
    return null;
  } catch (error) {
    return mapAsyncCommitFailure(files, authorization, plan, error, stage);
  }
}

function runGuardedWrite(
  files: GuardedWritePort,
  authorization: TargetAuthorization,
  bytes: Uint8Array,
): GuardedWriteResult {
  const preflight = checkObservation(
    files.observeTarget(authorization.targetPath),
    authorization,
    "preflight",
  );
  if (preflight !== null) return refusalResult(preflight);
  const plan = planWrite(authorization.targetPath);
  const failure = executeGuardedCommitSync(files, authorization, plan, bytes);
  if (failure !== null) return refusalResult(failure);
  let observed: TargetObservation;
  try {
    observed = files.observeTarget(authorization.targetPath);
  } catch {
    return refusalResult(
      new GuardedWriteError(
        "commit-uncertain",
        "The committed target could not be observed for its refreshed binding",
        true,
      ),
    );
  }
  return verifyCommittedTarget(observed, bytes, authorization);
}

async function runGuardedWriteAsync(
  files: AsyncDurableWritePort,
  authorization: TargetAuthorization,
  bytes: Uint8Array,
): Promise<GuardedWriteResult> {
  const preflight = checkObservation(
    await files.observeTarget(authorization.targetPath),
    authorization,
    "preflight",
  );
  if (preflight !== null) return refusalResult(preflight);
  const plan = planWrite(authorization.targetPath);
  const failure = await executeGuardedCommitAsync(files, authorization, plan, bytes);
  if (failure !== null) return refusalResult(failure);
  let observed: TargetObservation;
  try {
    observed = await files.observeTarget(authorization.targetPath);
  } catch {
    return refusalResult(
      new GuardedWriteError(
        "commit-uncertain",
        "The committed target could not be observed for its refreshed binding",
        true,
      ),
    );
  }
  return verifyCommittedTarget(observed, bytes, authorization);
}

/**
 * Execute one guarded durable write. Callers must have obtained an explicit
 * authorization (session Save, dialog selection, or new-target batch output).
 */
export function writeGuardedDurably(
  files: GuardedWritePort,
  authorization: TargetAuthorization,
  bytes: Uint8Array,
): GuardedWriteResult {
  try {
    return withTargetLock(authorization, () => runGuardedWrite(files, authorization, bytes));
  } catch (error) {
    if (error instanceof GuardedWriteError) return refusalResult(error);
    return refusalResult(
      new GuardedWriteError(
        "write-failed",
        `The file could not be written: ${errorMessage(error)}`,
      ),
    );
  }
}

async function writeGuardedDurablyAsync(
  files: AsyncDurableWritePort,
  authorization: TargetAuthorization,
  bytes: Uint8Array,
): Promise<GuardedWriteResult> {
  const keys = lockKeysFor(authorization);
  if (keys.some((key) => activeTargetLocks.has(key) || pendingAsyncLocks.has(key))) {
    return refusalResult(
      new GuardedWriteError("write-busy", "Another write to this target is already in progress"),
    );
  }
  for (const key of keys) pendingAsyncLocks.add(key);
  try {
    return await runGuardedWriteAsync(files, authorization, bytes);
  } catch (error) {
    if (error instanceof GuardedWriteError) return refusalResult(error);
    return refusalResult(
      new GuardedWriteError(
        "write-failed",
        `The file could not be written: ${errorMessage(error)}`,
      ),
    );
  } finally {
    for (const key of keys) pendingAsyncLocks.delete(key);
  }
}

/**
 * Replace or create one dialog-authorized export target. When no authorization
 * is supplied the target is authorized at the call; callers with an async step
 * between the dialog and the write (History PDF rendering) must pass the
 * authorization captured at selection time instead.
 */
export function writeExportDurably(
  files: GuardedWritePort,
  targetPath: string,
  bytes: Uint8Array,
  options: WriteOptions = {},
): FileBinding {
  const authorization =
    options.authorization ??
    (() => {
      const authorized = authorizeDialogTarget(
        files,
        targetPath,
        options.intent ?? "export-tabular",
        options.forbiddenAliases ?? [],
        options.selectionEpoch === undefined ? {} : { selectionEpoch: options.selectionEpoch },
      );
      if (!authorized.ok) throw authorized.error;
      return authorized.authorization;
    })();
  const result = writeGuardedDurably(files, authorization, bytes);
  if (!result.ok) throw result.error;
  return result.binding;
}

/**
 * Replace or create one asynchronous export target through the same shared
 * authorization, preflight, commit recheck and no-replace rules as the
 * synchronous boundary.
 */
export async function writeExportDurablyAsync(
  files: AsyncDurableWritePort,
  targetPath: string,
  bytes: Uint8Array,
  options: WriteOptions = {},
): Promise<FileBinding> {
  let authorization = options.authorization;
  if (authorization === undefined) {
    const authorized = await authorizeDialogTargetAsync(
      files,
      targetPath,
      options.intent ?? "export-tabular",
      options.forbiddenAliases ?? [],
      options.selectionEpoch === undefined ? {} : { selectionEpoch: options.selectionEpoch },
    );
    if (!authorized.ok) throw authorized.error;
    authorization = authorized.authorization;
  }
  const result = await writeGuardedDurablyAsync(files, authorization, bytes);
  if (!result.ok) throw result.error;
  return result.binding;
}
