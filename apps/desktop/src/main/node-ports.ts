/**
 * Node implementations of the document service ports.
 *
 * Filesystem calls are synchronous on purpose: the formats durable-write
 * contract is an ordered, synchronous sequence and has no await points where a
 * second writer could interleave. The service stays Electron-free; only
 * `dialog-port.ts` touches Electron.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { open, rename, rm, writeFile, type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { Timestamp } from "@slapgene/core";

import type { BatchFilePort } from "./batch-service";
import {
  bindingForBytes,
  writeExportDurably,
  type AsyncDurableWritePort,
  type FileBinding,
  type FileCapture,
  type TargetIdentity,
  type TargetObservation,
} from "./durable-export";
import type { LibraryFilePort } from "./document-library";
import type { LicenceFilePort } from "./licence-inventory";
import type { PrimerLibraryFilePort } from "./primer-library";
import type { SettingsFilePort } from "./settings";
import type {
  DocumentClockPort,
  DocumentFilePort,
  DocumentIdPort,
  RecoveryIndexPort,
} from "./document-service";

const UNSUPPORTED_DIRECTORY_FSYNC = new Set(["EISDIR", "EPERM", "EINVAL", "ENOTSUP", "EBADF"]);

function errorCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : "";
}

function absentCanonicalPath(targetPath: string): string {
  try {
    return path.join(realpathSync(path.dirname(targetPath)), path.basename(targetPath));
  } catch {
    return path.resolve(targetPath);
  }
}

function stableFileId(stats: BigIntStats): string | null {
  if (stats.dev === 0n && stats.ino === 0n) return null;
  return `${stats.dev.toString()}:${stats.ino.toString()}`;
}

function hashOpenFile(fd: number): string {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  let position = 0;
  for (;;) {
    const read = readSync(fd, buffer, 0, buffer.length, position);
    if (read === 0) break;
    hash.update(buffer.subarray(0, read));
    position += read;
  }
  return hash.digest("hex");
}

interface OpenedFile {
  readonly canonicalPath: string;
  readonly fileId: string | null;
}

function inspectEntry(
  targetPath: string,
):
  | { readonly ok: true; readonly lstat: BigIntStats }
  | { readonly ok: false; readonly status: "missing" | "unreadable"; readonly message: string } {
  try {
    return { ok: true, lstat: lstatSync(targetPath, { bigint: true }) };
  } catch (error) {
    return errorCode(error) === "ENOENT"
      ? { ok: false, status: "missing", message: "target is missing" }
      : { ok: false, status: "unreadable", message: "path could not be inspected" };
  }
}

type OpenOutcome =
  | { readonly ok: true; readonly opened: OpenedFile; readonly fd: number }
  | {
      readonly ok: false;
      readonly status: "missing" | "unreadable" | "invalid";
      readonly message: string;
    };

function openFd(targetPath: string, symbolicLink: boolean): OpenOutcome {
  let fd: number;
  try {
    fd = openSync(targetPath, "r");
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      return { ok: false, status: "unreadable", message: "target could not be opened" };
    }
    return symbolicLink
      ? { ok: false, status: "invalid", message: "target is a dangling symlink" }
      : { ok: false, status: "missing", message: "target is missing" };
  }
  try {
    const stats = fstatSync(fd, { bigint: true });
    if (!stats.isFile()) {
      closeSync(fd);
      return { ok: false, status: "invalid", message: "target is not a regular file" };
    }
    const canonicalPath = realpathSync(targetPath);
    const after = statSync(targetPath, { bigint: true });
    if (after.dev !== stats.dev || after.ino !== stats.ino) {
      closeSync(fd);
      return { ok: false, status: "invalid", message: "target changed while it was inspected" };
    }
    return {
      ok: true,
      fd,
      opened: { canonicalPath, fileId: stableFileId(stats) },
    };
  } catch {
    closeSync(fd);
    return { ok: false, status: "unreadable", message: "target path could not be resolved" };
  }
}

/**
 * Open one path and bind its stable identity before reading bytes, so the
 * bytes and the identity come from the same file description. A path whose
 * directory entry changed while it was read is an invalid observation rather
 * than a silently accepted binding.
 */
function openBoundFile(targetPath: string): OpenOutcome {
  const entry = inspectEntry(targetPath);
  if (!entry.ok) {
    return { ok: false, status: entry.status, message: entry.message };
  }
  if (entry.lstat.isDirectory()) {
    return { ok: false, status: "invalid", message: "target is a directory" };
  }
  return openFd(targetPath, entry.lstat.isSymbolicLink());
}

function captureFile(targetPath: string): FileCapture {
  const outcome = openBoundFile(targetPath);
  if (!outcome.ok) {
    if (outcome.status === "missing") return { status: "missing" };
    return { status: outcome.status, message: outcome.message };
  }
  const fd = outcome.fd;
  try {
    const bytes = new Uint8Array(readFileSync(fd));
    const binding: FileBinding = bindingForBytes(
      outcome.opened.canonicalPath,
      outcome.opened.fileId,
      bytes,
    );
    return { status: "captured", bytes, binding };
  } catch {
    return { status: "unreadable", message: "target could not be read" };
  } finally {
    closeSync(fd);
  }
}

function observeTarget(targetPath: string): TargetObservation {
  const outcome = openBoundFile(targetPath);
  if (!outcome.ok) {
    if (outcome.status === "missing") {
      return { status: "absent", canonicalPath: absentCanonicalPath(targetPath) };
    }
    return { status: outcome.status, message: outcome.message };
  }
  const fd = outcome.fd;
  try {
    const before = fstatSync(fd, { bigint: true });
    const sha256 = hashOpenFile(fd);
    const binding: FileBinding = {
      canonicalPath: outcome.opened.canonicalPath,
      fileId: outcome.opened.fileId,
      byteLength: Number(before.size),
      sha256,
    };
    return { status: "present", binding };
  } catch {
    return { status: "unreadable", message: "target could not be read" };
  } finally {
    closeSync(fd);
  }
}

function observeIdentity(targetPath: string): TargetIdentity {
  const outcome = openBoundFile(targetPath);
  if (!outcome.ok) {
    if (outcome.status === "missing") {
      return { status: "absent", canonicalPath: absentCanonicalPath(targetPath) };
    }
    return {
      status: outcome.status,
      message: outcome.message,
    };
  }
  try {
    return {
      status: "present",
      canonicalPath: outcome.opened.canonicalPath,
      fileId: outcome.opened.fileId,
    };
  } finally {
    closeSync(outcome.fd);
  }
}

export function createNodeFilePort(): DocumentFilePort {
  return {
    captureFile,
    observeTarget,
    observeIdentity,
    readFile(targetPath: string): Uint8Array {
      return new Uint8Array(readFileSync(targetPath));
    },
    statSize(targetPath: string): number | null {
      const stats = statSync(targetPath, { throwIfNoEntry: false });
      return stats !== undefined && stats.isFile() ? stats.size : null;
    },
    writeFile(targetPath: string, bytes: Uint8Array): void {
      const existing = statSync(targetPath, { throwIfNoEntry: false });
      const mode = existing === undefined ? 0o600 : existing.mode & 0o777;
      writeFileSync(targetPath, bytes, { mode });
    },
    fsyncFile(targetPath: string): void {
      const handle = openSync(targetPath, "r+");
      try {
        fsyncSync(handle);
      } finally {
        closeSync(handle);
      }
    },
    fsyncDirectory(directory: string): void {
      let handle: number;
      try {
        handle = openSync(directory, "r");
      } catch (error) {
        if (UNSUPPORTED_DIRECTORY_FSYNC.has(errorCode(error))) return;
        throw error;
      }
      try {
        fsyncSync(handle);
      } catch (error) {
        if (!UNSUPPORTED_DIRECTORY_FSYNC.has(errorCode(error))) throw error;
      } finally {
        closeSync(handle);
      }
    },
    rename(from: string, to: string): void {
      renameSync(from, to);
    },
    link(from: string, to: string): void {
      linkSync(from, to);
    },
    remove(targetPath: string): void {
      rmSync(targetPath, { force: true });
    },
  };
}

/**
 * Asynchronous implementation of the durable-write port. The enzyme set export
 * already awaits `node:fs/promises`; this keeps that shape instead of forcing
 * an asynchronous filesystem through the synchronous document port. The order
 * of the calls the export makes is the durable contract's, not this module's.
 */
export function createNodeAsyncDurableWritePort(): AsyncDurableWritePort {
  return {
    async captureFile(targetPath: string): Promise<FileCapture> {
      return captureFile(targetPath);
    },
    async observeTarget(targetPath: string): Promise<TargetObservation> {
      return observeTarget(targetPath);
    },
    async link(from: string, to: string): Promise<void> {
      linkSync(from, to);
    },
    async writeFile(targetPath: string, bytes: Uint8Array): Promise<void> {
      // 0o600 matches the synchronous export port: a temporary file never
      // exists yet, so the export's final mode is the same on both paths and
      // is never wider than the umask default.
      await writeFile(targetPath, bytes, { mode: 0o600 });
    },
    async fsyncFile(targetPath: string): Promise<void> {
      const handle = await open(targetPath, "r+");
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
    },
    async fsyncDirectory(directory: string): Promise<void> {
      let handle: FileHandle;
      try {
        handle = await open(directory, "r");
      } catch (error) {
        if (UNSUPPORTED_DIRECTORY_FSYNC.has(errorCode(error))) return;
        throw error;
      }
      try {
        await handle.sync();
      } catch (error) {
        if (!UNSUPPORTED_DIRECTORY_FSYNC.has(errorCode(error))) throw error;
      } finally {
        await handle.close();
      }
    },
    async rename(from: string, to: string): Promise<void> {
      await rename(from, to);
    },
    async remove(targetPath: string): Promise<void> {
      await rm(targetPath, { force: true });
    },
  };
}

export function createLicenceFilePort(): LicenceFilePort {
  return {
    readText(targetPath: string): string {
      return readFileSync(targetPath, "utf8");
    },
  };
}

export function createClockPort(): DocumentClockPort {
  return {
    now: (): Timestamp => new Date().toISOString(),
  };
}

export function createDocumentIdPort(): DocumentIdPort {
  return {
    documentToken: (): string => `doc_${randomUUID()}`,
    recoveryId: (): string => `rec_${randomUUID()}`,
    writeToken: (): string => `w${randomUUID().replace(/-/gu, "").slice(0, 16)}`,
    collectionId: (): string => `col_${randomUUID()}`,
    recentId: (): string => `rct_${randomUUID()}`,
  };
}

/** Batch listing shares the document file port and adds a directory listing. */
export function createNodeBatchFilePort(): BatchFilePort {
  return {
    ...createNodeFilePort(),
    listFiles(directory: string): readonly string[] {
      return readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort();
    },
  };
}

export function createPrimerLibraryIdPort(): { primerId(): string } {
  return {
    primerId: (): string => `pl_${randomUUID()}`,
  };
}

export function createRecoveryIndexPort(userDataDirectory: string): RecoveryIndexPort {
  const indexPath = path.join(userDataDirectory, "recovery-index.json");
  return {
    readRecoveryIndex(): string | null {
      try {
        return readFileSync(indexPath, "utf8");
      } catch {
        return null;
      }
    },
    writeRecoveryIndex(text: string): void {
      writeTextAtomically(indexPath, text);
    },
  };
}

export function createLibraryFilePort(userDataDirectory: string): LibraryFilePort {
  const collectionPath = path.join(userDataDirectory, "collection.json");
  const recentPath = path.join(userDataDirectory, "recent-files.json");
  return {
    readCollection(): string | null {
      try {
        return readFileSync(collectionPath, "utf8");
      } catch {
        return null;
      }
    },
    writeCollection(text: string): void {
      writeTextAtomically(collectionPath, text);
    },
    readRecent(): string | null {
      try {
        return readFileSync(recentPath, "utf8");
      } catch {
        return null;
      }
    },
    writeRecent(text: string): void {
      writeTextAtomically(recentPath, text);
    },
  };
}

function writeTextAtomically(targetPath: string, text: string): void {
  writeDurably(targetPath, new TextEncoder().encode(text));
}

const durableFilePort = createNodeFilePort();

/**
 * Replace or create one application-owned file through the shared guarded
 * durable-write boundary: sibling temporary file, fsync, directory fsync,
 * identity/fingerprint recheck, atomic commit and final directory fsync.
 */
function writeDurably(targetPath: string, bytes: Uint8Array): void {
  mkdirSync(path.dirname(targetPath), { recursive: true });
  writeExportDurably(durableFilePort, targetPath, bytes, { intent: "internal" });
}

/**
 * Decode a UTF-8 text file strictly. Node's `readFileSync(..., "utf8")`
 * replaces malformed byte sequences with U+FFFD; for an untrusted library or
 * CSV that would silently change user data and then overwrite the original
 * bytes on the next save. A malformed sequence is a read failure instead.
 */
function readUtf8Strict(targetPath: string): string {
  const bytes = readFileSync(targetPath);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("The file is not valid UTF-8");
  }
}

/**
 * The primer database lives beside the collection and recent list in user data.
 * Both the library file and CSV import/export use the durable-write contract, so
 * an interrupted write never leaves a truncated primer library or export.
 */
export function createPrimerLibraryFilePort(userDataDirectory: string): PrimerLibraryFilePort {
  const libraryPath = path.join(userDataDirectory, "primer-library.json");
  return {
    readLibrary(): string | null {
      try {
        return readUtf8Strict(libraryPath);
      } catch (error) {
        // Only a missing file is an empty library. An unreadable file is a
        // refusal so the service never replaces data it could not see.
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      }
    },
    writeLibrary(bytes: Uint8Array): void {
      writeDurably(libraryPath, bytes);
    },
    sizeOf(targetPath: string): number | null {
      const stats = statSync(targetPath, { throwIfNoEntry: false });
      return stats !== undefined && stats.isFile() ? stats.size : null;
    },
    readText(targetPath: string): string {
      return readUtf8Strict(targetPath);
    },
    writeText(targetPath: string, text: string): void {
      writeDurably(targetPath, new TextEncoder().encode(text));
    },
  };
}

/**
 * Application settings live beside the library files. A missing file yields
 * defaults; an unreadable file is a refusal so the service never replaces
 * settings it could not see. Writes use the durable-write contract.
 */
export function createSettingsFilePort(userDataDirectory: string): SettingsFilePort {
  const settingsPath = path.join(userDataDirectory, "settings.json");
  return {
    readSettings(): string | null {
      try {
        return readUtf8Strict(settingsPath);
      } catch (error) {
        if (errorCode(error) === "ENOENT") return null;
        throw error;
      }
    },
    writeSettings(bytes: Uint8Array): void {
      writeDurably(settingsPath, bytes);
    },
  };
}
