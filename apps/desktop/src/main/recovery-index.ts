/**
 * Persistent recovery index.
 *
 * Journal files live beside their target documents, so the main process needs a
 * list of targets it has seen to find them again after a restart. The index is
 * stored in the user-data directory and contains no journal or document bytes.
 * It is validated as untrusted input on every read: a corrupt or hostile index
 * yields an empty list rather than a path traversal or a crash.
 */
import type { FileBinding } from "@slapgene/formats";

import { isDocumentFormatId, type DocumentFormatId } from "../shared/ipc";

const RECOVERY_INDEX_VERSION = 2 as const;
export const RECOVERY_INDEX_LIMITS = Object.freeze({
  maxEntries: 512,
  maxPathLength: 4096,
  maxTokenLength: 256,
});

export interface RecoveryIndexEntry {
  readonly recoveryId: string;
  /** Absolute target path. Main-process only; never crosses IPC. */
  readonly targetPath: string;
  readonly formatId: DocumentFormatId;
  readonly documentId: string;
  /** Saved-target binding this target's journals are based on. */
  readonly targetBinding: FileBinding;
}

export interface RecoveryIndex {
  readonly entries: readonly RecoveryIndexEntry[];
}

export const EMPTY_RECOVERY_INDEX: RecoveryIndex = Object.freeze({ entries: [] });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= RECOVERY_INDEX_LIMITS.maxTokenLength &&
    !/\s/u.test(value)
  );
}

function isBindingPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 4096 &&
    !value.includes("\u0000")
  );
}

function isBindingFileId(value: unknown): value is string | null {
  if (value === null) return true;
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function isBindingLength(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isBindingSha(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

function parseBinding(value: unknown): FileBinding | null {
  if (!isRecord(value)) return null;
  const canonicalPath = value["canonicalPath"];
  const fileId = value["fileId"];
  const byteLength = value["byteLength"];
  const sha256 = value["sha256"];
  if (!isBindingPath(canonicalPath)) return null;
  if (!isBindingFileId(fileId)) return null;
  if (!isBindingLength(byteLength)) return null;
  if (!isBindingSha(sha256)) return null;
  return { canonicalPath, fileId, byteLength, sha256 };
}

function isEntryPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= RECOVERY_INDEX_LIMITS.maxPathLength &&
    !value.includes("\u0000")
  );
}

function parseEntry(value: unknown): RecoveryIndexEntry | null {
  if (!isRecord(value)) return null;
  const recoveryId = value["recoveryId"];
  const targetPath = value["targetPath"];
  const formatId = value["formatId"];
  const documentId = value["documentId"];
  if (!isToken(recoveryId)) return null;
  if (!isToken(documentId)) return null;
  if (!isDocumentFormatId(formatId)) return null;
  if (!isEntryPath(targetPath)) return null;
  const parsedBinding = parseBinding(value["targetBinding"]);
  if (parsedBinding === null) return null;
  return { recoveryId, targetPath, formatId, documentId, targetBinding: parsedBinding };
}

export function parseRecoveryIndex(text: string | null): RecoveryIndex {
  if (text === null) return EMPTY_RECOVERY_INDEX;
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return EMPTY_RECOVERY_INDEX;
  }
  if (!isRecord(raw) || raw["schemaVersion"] !== RECOVERY_INDEX_VERSION) {
    return EMPTY_RECOVERY_INDEX;
  }
  const entries = raw["entries"];
  if (!Array.isArray(entries)) return EMPTY_RECOVERY_INDEX;
  const parsed: RecoveryIndexEntry[] = [];
  for (const candidate of entries.slice(0, RECOVERY_INDEX_LIMITS.maxEntries)) {
    const entry = parseEntry(candidate);
    if (entry !== null) parsed.push(entry);
  }
  return { entries: parsed };
}

export function serializeRecoveryIndex(index: RecoveryIndex): string {
  return `${JSON.stringify(
    {
      schemaVersion: RECOVERY_INDEX_VERSION,
      entries: index.entries.map((entry) => ({
        recoveryId: entry.recoveryId,
        targetPath: entry.targetPath,
        formatId: entry.formatId,
        documentId: entry.documentId,
        targetBinding: entry.targetBinding,
      })),
    },
    null,
    2,
  )}\n`;
}
