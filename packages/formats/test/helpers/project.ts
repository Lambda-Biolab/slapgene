import { readFileSync } from "node:fs";

import {
  appendSnapshotEvent,
  createRootHistory,
  type HistoryGraph,
  type MoleculeDocument,
  type SavePoint,
  type Timestamp,
} from "@slapgene/core";
import { unzipSync, zipSync } from "fflate";

import { parseGenbank } from "../../src/genbank.js";
import { historyFingerprint } from "../../src/project.js";
import { parseSnapGeneDna } from "../../src/snapgene.js";
import type { RepositoryByteStore } from "../../src/repository.js";
import type { ProjectClock, ProjectUnknownEntry } from "../../src/project.js";

export const NOW = "2026-01-02T03:04:05.000Z" as Timestamp;
export const LATER = "2026-02-03T04:05:06.000Z" as Timestamp;

export function fixedClock(now: Timestamp = NOW): ProjectClock {
  return { now: () => now };
}

export const fixtureUrls = {
  dna: new URL("../../../../tests/ove/fixtures/annotated_circular.dna", import.meta.url),
  genbank: new URL("../../../../tests/ove/fixtures/annotated_linear.gb", import.meta.url),
  legacyProject: new URL("../../../../tests/ove/fixtures/annotated_primers.sdna", import.meta.url),
};

export function fixtureBytes(name: keyof typeof fixtureUrls): Uint8Array {
  return new Uint8Array(readFileSync(fixtureUrls[name]));
}

export function dnaDocument(documentId = "dna-doc", revision = 0): MoleculeDocument {
  const parsed = parseSnapGeneDna(fixtureBytes("dna"), {
    documentId,
    revision,
    name: "annotated_circular",
  });
  if (!parsed.ok) {
    throw new Error(parsed.diagnostics.map((entry) => entry.message).join("; "));
  }
  return parsed.value;
}

export function genbankDocument(documentId = "gb-doc", revision = 0): MoleculeDocument {
  const parsed = parseGenbank(new TextDecoder().decode(fixtureBytes("genbank")), {
    documentId,
    revision,
    name: "annotated_linear",
  });
  if (!parsed.ok) {
    throw new Error(parsed.diagnostics.map((entry) => entry.message).join("; "));
  }
  return parsed.value;
}

export function historyClock(): {
  readonly now: () => Timestamp;
  readonly nextId: (prefix: string) => string;
  readonly author: string;
} {
  let counter = 0;
  return {
    now: () => NOW,
    nextId: (prefix) => {
      counter += 1;
      return `${prefix}:${String(counter)}`;
    },
    author: "test-author",
  };
}

export function rootHistory(document: MoleculeDocument): HistoryGraph {
  return createRootHistory(document, historyClock());
}

export function twoEventHistory(document: MoleculeDocument): {
  readonly history: HistoryGraph;
  readonly current: MoleculeDocument;
} {
  const root = rootHistory(document);
  const current: MoleculeDocument = { ...document, revision: document.revision + 1 };
  const history = appendSnapshotEvent(root, {
    inputDocument: document,
    outputDocument: current,
    label: "Edit",
    parameters: { test: true },
    clock: historyClock(),
  });
  return { history, current };
}

export function savePointFor(
  document: MoleculeDocument,
  savedAt: Timestamp = NOW,
  history: HistoryGraph | null = null,
): SavePoint {
  return {
    documentId: document.documentId,
    revision: document.revision,
    historyFingerprint: historyFingerprint(history),
    savedAt,
    formatId: "opengene-project",
  };
}

export class MemoryStore implements RepositoryByteStore {
  bytes: Uint8Array | null = null;

  read(): Uint8Array | null {
    return this.bytes;
  }

  write(bytes: Uint8Array): void {
    this.bytes = bytes;
  }
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function eocdOffset(bytes: Uint8Array): number {
  const view = viewOf(bytes);
  for (let offset = bytes.length - 22; offset >= 0; offset -= 1) {
    if (view.getUint32(offset, true) !== 0x06054b50) {
      continue;
    }
    if (offset + 22 + view.getUint16(offset + 20, true) === bytes.length) {
      return offset;
    }
  }
  throw new Error("No end-of-central-directory record");
}

interface CentralEntry {
  readonly offset: number;
  readonly name: string;
  readonly recordLength: number;
}

export function centralEntries(bytes: Uint8Array): CentralEntry[] {
  const view = viewOf(bytes);
  const eocd = eocdOffset(bytes);
  const count = view.getUint16(eocd + 10, true);
  const offset = view.getUint32(eocd + 16, true);
  const entries: CentralEntry[] = [];
  let cursor = offset;
  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error(`Bad central signature at ${String(cursor)}`);
    }
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const name = new TextDecoder().decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
    const recordLength = 46 + nameLength + extraLength + commentLength;
    entries.push({ offset: cursor, name, recordLength });
    cursor += recordLength;
  }
  return entries;
}

export function duplicateFirstCentralEntry(bytes: Uint8Array): Uint8Array {
  const view = viewOf(bytes);
  const eocd = eocdOffset(bytes);
  const count = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  const first = centralEntries(bytes)[0];
  if (first === undefined) {
    throw new Error("Container has no central entries");
  }
  const output = new Uint8Array(bytes.length + first.recordLength);
  output.set(bytes.subarray(0, centralOffset + centralSize), 0);
  output.set(
    bytes.subarray(first.offset, first.offset + first.recordLength),
    centralOffset + centralSize,
  );
  output.set(bytes.subarray(eocd), centralOffset + centralSize + first.recordLength);
  const outputView = viewOf(output);
  const newEocd = centralOffset + centralSize + first.recordLength;
  outputView.setUint16(newEocd + 8, count + 1, true);
  outputView.setUint16(newEocd + 10, count + 1, true);
  outputView.setUint32(newEocd + 12, centralSize + first.recordLength, true);
  return output;
}

export function patchEntryUncompressedSize(
  bytes: Uint8Array,
  name: string,
  size: number,
): Uint8Array {
  const output = new Uint8Array(bytes);
  const entry = centralEntries(output).find((candidate) => candidate.name === name);
  if (entry === undefined) {
    throw new Error(`No central entry named ${name}`);
  }
  viewOf(output).setUint32(entry.offset + 24, size, true);
  return output;
}

export function patchEntryCompressedSize(
  bytes: Uint8Array,
  name: string,
  size: number,
): Uint8Array {
  const output = new Uint8Array(bytes);
  const entry = centralEntries(output).find((candidate) => candidate.name === name);
  if (entry === undefined) {
    throw new Error(`No central entry named ${name}`);
  }
  viewOf(output).setUint32(entry.offset + 20, size, true);
  return output;
}

/**
 * Append a ZIP comment whose final 22 bytes mimic an end-of-central-directory
 * record. The fake record's comment length is deliberately inconsistent, so a
 * strict reader accepts the real EOCD while a naive signature scan (fflate)
 * follows the fake one.
 */
export function appendCommentWithFakeEocd(bytes: Uint8Array): Uint8Array {
  const comment = new Uint8Array(64);
  const fake = comment.length - 22;
  const commentView = viewOf(comment);
  commentView.setUint32(fake, 0x06054b50, true);
  commentView.setUint16(fake + 8, 0, true);
  commentView.setUint16(fake + 10, 0, true);
  commentView.setUint32(fake + 16, 0, true);
  commentView.setUint16(fake + 20, 0xffff, true);
  const output = new Uint8Array(bytes.length + comment.length);
  output.set(bytes, 0);
  output.set(comment, bytes.length);
  viewOf(output).setUint16(eocdOffset(bytes) + 20, comment.length, true);
  return output;
}

/**
 * Extend the last central-directory entry with a comment that ends in a ZIP64
 * end-of-central-directory locator. A reader that trusts only the 32-bit EOCD
 * fields sees a valid archive, while fflate follows the locator to a hidden
 * directory.
 */
export function insertZip64LocatorComment(bytes: Uint8Array): Uint8Array {
  const eocd = eocdOffset(bytes);
  const view = viewOf(bytes);
  const count = view.getUint16(eocd + 10, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  let lastHeader = centralOffset;
  for (let index = 0; index < count; index += 1) {
    const nameLength = view.getUint16(lastHeader + 28, true);
    const extraLength = view.getUint16(lastHeader + 30, true);
    const commentLength = view.getUint16(lastHeader + 32, true);
    if (index === count - 1) {
      break;
    }
    lastHeader += 46 + nameLength + extraLength + commentLength;
  }

  const commentLength = 200;
  const comment = new Uint8Array(commentLength);
  const commentView = viewOf(comment);
  // Hidden ZIP64 EOCD whose entry count is zero.
  commentView.setUint32(0, 0x06064b50, true);
  commentView.setUint32(32, 0, true);
  commentView.setUint32(48, 0, true);
  // Locator in the final 20 bytes before the new EOCD.
  const locator = commentLength - 20;
  commentView.setUint32(locator, 0x07064b50, true);
  commentView.setUint32(locator + 4, 0, true);
  commentView.setUint32(locator + 8, eocd, true);
  commentView.setUint32(locator + 12, 1, true);

  const output = new Uint8Array(bytes.length + commentLength);
  output.set(bytes.subarray(0, eocd), 0);
  output.set(comment, eocd);
  output.set(bytes.subarray(eocd), eocd + commentLength);
  const outputView = viewOf(output);
  const newEocd = eocd + commentLength;
  outputView.setUint32(newEocd + 12, view.getUint32(eocd + 12, true) + commentLength, true);
  outputView.setUint16(lastHeader + 32, commentLength, true);
  return output;
}

export function replaceEntry(
  bytes: Uint8Array,
  path: string,
  content: Uint8Array,
  mtime: Timestamp = NOW,
): Uint8Array {
  const entries = unzipSync(bytes);
  if (entries[path] === undefined) {
    throw new Error(`No entry named ${path}`);
  }
  const zippable = Object.create(null) as Record<string, [Uint8Array, { mtime: Date }]>;
  for (const key of Object.keys(entries)) {
    zippable[key] = [
      key === path ? content : (entries[key] as Uint8Array),
      { mtime: new Date(mtime) },
    ];
  }
  return zipSync(zippable, { level: 6 });
}

export function unknownEntry(path: string, bytes: Uint8Array): ProjectUnknownEntry {
  return { path, bytes };
}
