/**
 * SlapGene document library: one saved collection and one recent-file list.
 *
 * The collection and the recent list deliberately live in separate files and
 * are separate IPC lists. Both are validated as untrusted input on every read:
 * a corrupt entry is dropped instead of producing a path traversal, crash or
 * silently trusted metadata. The files store only what the user chose: display
 * name, format, the chosen path and a timestamp. No secrets, credentials or
 * document bytes are stored.
 *
 * Paths never cross IPC. Listing returns entry ids and metadata; opening an
 * entry resolves its path in the main process and goes through the same
 * document service as a dialog open.
 */
import type { Timestamp } from "@slapgene/core";

import {
  documentRefusal,
  isDocumentFormatId,
  type CollectionEntry,
  type CollectionListResponse,
  type DocumentFormatId,
  type DocumentOpenResponse,
  type DocumentRefusal,
  type OperationResponse,
  type RecentEntry,
  type RecentListResponse,
} from "../shared/ipc";
import type { DocumentSessionInfo } from "./document-service";

export const COLLECTION_FILE_VERSION = 1 as const;
export const RECENT_FILE_VERSION = 1 as const;
export const LIBRARY_LIMITS = Object.freeze({
  maxCollectionEntries: 512,
  maxRecentEntries: 24,
  maxNameLength: 1024,
  maxPathLength: 4096,
  maxTokenLength: 256,
});

export interface CollectionRecord {
  readonly collectionId: string;
  readonly name: string;
  readonly formatId: DocumentFormatId;
  readonly path: string;
  readonly addedAt: string;
}

export interface RecentRecord {
  readonly recentId: string;
  readonly name: string;
  readonly formatId: DocumentFormatId;
  readonly path: string;
  readonly openedAt: string;
}

export interface LibraryFilePort {
  readCollection(): string | null;
  writeCollection(text: string): void;
  readRecent(): string | null;
  writeRecent(text: string): void;
}

export interface LibraryDocumentPort {
  info(documentId: string): DocumentSessionInfo | null;
  openPath(path: string): Promise<DocumentOpenResponse>;
}

export interface LibraryIdPort {
  collectionId(): string;
  recentId(): string;
}

export interface LibraryClockPort {
  now(): Timestamp;
}

export interface DocumentLibraryPorts {
  readonly files: LibraryFilePort;
  readonly documents: LibraryDocumentPort;
  readonly ids: LibraryIdPort;
  readonly clock: LibraryClockPort;
}

export interface DocumentLibrary {
  listCollection(): CollectionListResponse;
  addCurrent(payload: { readonly documentId: string }): OperationResponse;
  removeFromCollection(payload: { readonly collectionId: string }): OperationResponse;
  openCollectionEntry(payload: { readonly collectionId: string }): Promise<DocumentOpenResponse>;
  listRecent(): RecentListResponse;
  openRecentFile(payload: { readonly recentId: string }): Promise<DocumentOpenResponse>;
  /** Advisory: a failed recent write never fails the document open. */
  /** Recording a recent entry always names a saved target, never a new document. */
  recordRecent(info: DocumentSessionInfo & { readonly path: string }): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= LIBRARY_LIMITS.maxTokenLength &&
    !/\s/u.test(value)
  );
}

function isTimestampText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 40 &&
    /^\d{4}-\d{2}-\d{2}T/u.test(value) &&
    value.endsWith("Z")
  );
}

function isPathText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= LIBRARY_LIMITS.maxPathLength &&
    !value.includes("\u0000")
  );
}

function isNameText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= LIBRARY_LIMITS.maxNameLength &&
    !value.includes("\u0000")
  );
}

function parseEntryRecord(value: unknown): CollectionRecord | null {
  if (!isRecord(value)) return null;
  const collectionId = value["collectionId"];
  const name = value["name"];
  const formatId = value["formatId"];
  const path = value["path"];
  const addedAt = value["addedAt"];
  if (!isToken(collectionId) || !isNameText(name) || !isDocumentFormatId(formatId)) {
    return null;
  }
  if (!isPathText(path) || !isTimestampText(addedAt)) return null;
  return { collectionId, name, formatId, path, addedAt };
}

function parseRecentRecord(value: unknown): RecentRecord | null {
  if (!isRecord(value)) return null;
  const recentId = value["recentId"];
  const name = value["name"];
  const formatId = value["formatId"];
  const path = value["path"];
  const openedAt = value["openedAt"];
  if (!isToken(recentId) || !isNameText(name) || !isDocumentFormatId(formatId)) {
    return null;
  }
  if (!isPathText(path) || !isTimestampText(openedAt)) return null;
  return { recentId, name, formatId, path, openedAt };
}

function parseEnvelope(text: string | null, version: number, field: string): readonly unknown[] {
  if (text === null) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return [];
  }
  if (!isRecord(raw) || raw["schemaVersion"] !== version) return [];
  const entries = raw[field];
  return Array.isArray(entries) ? entries : [];
}

export function parseCollectionFile(text: string | null): readonly CollectionRecord[] {
  if (text === null) return [];
  if (text.length > 4 * 1024 * 1024) return [];
  const parsed: CollectionRecord[] = [];
  for (const candidate of parseEnvelope(text, COLLECTION_FILE_VERSION, "entries").slice(
    0,
    LIBRARY_LIMITS.maxCollectionEntries,
  )) {
    const entry = parseEntryRecord(candidate);
    if (entry !== null) parsed.push(entry);
  }
  return parsed;
}

export function parseRecentFile(text: string | null): readonly RecentRecord[] {
  if (text === null) return [];
  if (text.length > 4 * 1024 * 1024) return [];
  const parsed: RecentRecord[] = [];
  for (const candidate of parseEnvelope(text, RECENT_FILE_VERSION, "entries").slice(
    0,
    LIBRARY_LIMITS.maxRecentEntries,
  )) {
    const entry = parseRecentRecord(candidate);
    if (entry !== null) parsed.push(entry);
  }
  return parsed;
}

export function serializeCollectionFile(entries: readonly CollectionRecord[]): string {
  return `${JSON.stringify(
    {
      schemaVersion: COLLECTION_FILE_VERSION,
      entries: entries.map((entry) => ({
        collectionId: entry.collectionId,
        name: entry.name,
        formatId: entry.formatId,
        path: entry.path,
        addedAt: entry.addedAt,
      })),
    },
    null,
    2,
  )}\n`;
}

export function serializeRecentFile(entries: readonly RecentRecord[]): string {
  return `${JSON.stringify(
    {
      schemaVersion: RECENT_FILE_VERSION,
      entries: entries.map((entry) => ({
        recentId: entry.recentId,
        name: entry.name,
        formatId: entry.formatId,
        path: entry.path,
        openedAt: entry.openedAt,
      })),
    },
    null,
    2,
  )}\n`;
}

function failure(code: Parameters<typeof documentRefusal>[0], message: string): DocumentRefusal {
  return documentRefusal(code, message);
}

function readCollection(port: LibraryFilePort): readonly CollectionRecord[] {
  try {
    return parseCollectionFile(port.readCollection());
  } catch {
    return [];
  }
}

function readRecent(port: LibraryFilePort): readonly RecentRecord[] {
  try {
    return parseRecentFile(port.readRecent());
  } catch {
    return [];
  }
}

export function createDocumentLibrary(ports: DocumentLibraryPorts): DocumentLibrary {
  function writeCollection(entries: readonly CollectionRecord[]): boolean {
    try {
      ports.files.writeCollection(serializeCollectionFile(entries));
      return true;
    } catch {
      return false;
    }
  }

  function writeRecent(entries: readonly RecentRecord[]): boolean {
    try {
      ports.files.writeRecent(serializeRecentFile(entries));
      return true;
    } catch {
      return false;
    }
  }

  function entrySummary(entry: CollectionRecord): CollectionEntry {
    return {
      collectionId: entry.collectionId,
      name: entry.name,
      formatId: entry.formatId,
      addedAt: entry.addedAt,
    };
  }

  function recentSummary(entry: RecentRecord): RecentEntry {
    return {
      recentId: entry.recentId,
      name: entry.name,
      formatId: entry.formatId,
      openedAt: entry.openedAt,
    };
  }

  return {
    listCollection(): CollectionListResponse {
      return {
        ok: true,
        entries: readCollection(ports.files).map(entrySummary),
      };
    },

    addCurrent(payload: { readonly documentId: string }): OperationResponse {
      const info = ports.documents.info(payload.documentId);
      if (info === null) return failure("unknown-document", "Unknown document session");
      if (info.path === null) {
        // A collection entry is a saved target; a new document has none yet.
        return failure("library-failed", "Save the document before adding it to the collection");
      }
      const entries = readCollection(ports.files);
      const existing = entries.find((entry) => entry.path === info.path);
      if (existing === undefined && entries.length >= LIBRARY_LIMITS.maxCollectionEntries) {
        return failure(
          "library-failed",
          `The collection is full (${String(LIBRARY_LIMITS.maxCollectionEntries)} entries)`,
        );
      }
      const now = ports.clock.now();
      const next: CollectionRecord =
        existing === undefined
          ? {
              collectionId: ports.ids.collectionId(),
              name: info.name,
              formatId: info.formatId,
              path: info.path,
              addedAt: now,
            }
          : { ...existing, name: info.name, formatId: info.formatId };
      const updated =
        existing === undefined
          ? [...entries, next]
          : entries.map((entry) => (entry.path === info.path ? next : entry));
      if (!writeCollection(updated)) {
        return failure("library-failed", "The collection file could not be written");
      }
      return { ok: true };
    },

    removeFromCollection(payload: { readonly collectionId: string }): OperationResponse {
      const entries = readCollection(ports.files);
      const remaining = entries.filter((entry) => entry.collectionId !== payload.collectionId);
      if (remaining.length === entries.length) {
        return failure("unknown-collection", "Unknown collection entry");
      }
      if (!writeCollection(remaining)) {
        return failure("library-failed", "The collection file could not be written");
      }
      return { ok: true };
    },

    async openCollectionEntry(payload: {
      readonly collectionId: string;
    }): Promise<DocumentOpenResponse> {
      const entries = readCollection(ports.files);
      const entry = entries.find((candidate) => candidate.collectionId === payload.collectionId);
      if (entry === undefined) {
        return failure("unknown-collection", "Unknown collection entry");
      }
      const opened = await ports.documents.openPath(entry.path);
      if (opened.ok) {
        const updated = entries.map((candidate) =>
          candidate.collectionId === entry.collectionId
            ? {
                ...candidate,
                name: opened.document.name,
                formatId: opened.formatId,
              }
            : candidate,
        );
        writeCollection(updated);
      }
      return opened;
    },

    listRecent(): RecentListResponse {
      return { ok: true, entries: readRecent(ports.files).map(recentSummary) };
    },

    async openRecentFile(payload: { readonly recentId: string }): Promise<DocumentOpenResponse> {
      const entries = readRecent(ports.files);
      const entry = entries.find((candidate) => candidate.recentId === payload.recentId);
      if (entry === undefined) {
        return failure("unknown-recent", "Unknown recent file");
      }
      const opened = await ports.documents.openPath(entry.path);
      if (opened.ok) {
        writeRecent(
          entries.map((candidate) =>
            candidate.recentId === entry.recentId
              ? {
                  ...candidate,
                  name: opened.document.name,
                  formatId: opened.formatId,
                  openedAt: ports.clock.now(),
                }
              : candidate,
          ),
        );
      }
      return opened;
    },

    recordRecent(info: DocumentSessionInfo & { readonly path: string }): void {
      const entries = readRecent(ports.files);
      const existing = entries.find((entry) => entry.path === info.path);
      const next: RecentRecord = {
        recentId: existing?.recentId ?? ports.ids.recentId(),
        name: info.name,
        formatId: info.formatId,
        path: info.path,
        openedAt: ports.clock.now(),
      };
      const withoutPath = entries.filter((entry) => entry.path !== info.path);
      writeRecent([next, ...withoutPath].slice(0, LIBRARY_LIMITS.maxRecentEntries));
    },
  };
}
