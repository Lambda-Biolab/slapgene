/**
 * Path-to-format policy. Resolution is by extension only; file content is never
 * trusted to select a codec, and an unknown extension is refused rather than
 * guessed. Extensions, batch eligibility and dialog lists come from the shared
 * format catalogue so one table drives every surface. The limits are the
 * formats package's untrusted-input budgets.
 */
import { FORMAT_LIMITS, PROJECT_LIMITS, type RepositoryFormatId } from "@slapgene/formats";

import { DOCUMENT_FORMAT_IDS, type DocumentFormatId } from "../shared/ipc";
import {
  formatCatalogueEntry,
  formatExtensions,
  primaryExtension,
} from "../shared/format-catalogue";

const EXTENSION_FORMATS: ReadonlyMap<string, DocumentFormatId> = new Map(
  (Object.values(DOCUMENT_FORMAT_IDS) as readonly DocumentFormatId[]).flatMap((formatId) =>
    formatExtensions(formatId).map((extension) => [extension, formatId] as const),
  ),
);

/** Batch conversion reads every catalogue format, including multi-document projects. */
export function isBatchSourceFormat(formatId: DocumentFormatId): boolean {
  return formatCatalogueEntry(formatId).batchSource;
}

export function documentExtensions(formatId: DocumentFormatId): readonly string[] {
  return formatExtensions(formatId);
}

export function pathMatchesFormat(targetPath: string, formatId: DocumentFormatId): boolean {
  const lastDot = targetPath.lastIndexOf(".");
  if (lastDot < 0) return false;
  return documentExtensions(formatId).includes(targetPath.slice(lastDot).toLowerCase());
}

export function documentExtension(formatId: DocumentFormatId): string {
  return primaryExtension(formatId);
}

export function detectDocumentFormat(targetPath: string): DocumentFormatId | null {
  const lastDot = targetPath.lastIndexOf(".");
  if (lastDot < 0) return null;
  const extension = targetPath.slice(lastDot).toLowerCase();
  return EXTENSION_FORMATS.get(extension) ?? null;
}

/**
 * True when the format has a codec writer, which is what every repository port
 * needs. Plain text is import-only: a caller that builds a repository must
 * narrow through this predicate rather than assume every catalogue format is
 * writable.
 */
export function isWritableFormatId(formatId: DocumentFormatId): formatId is RepositoryFormatId {
  return formatId !== DOCUMENT_FORMAT_IDS.plainText;
}

export function documentByteLimit(formatId: DocumentFormatId): number {
  return formatId === DOCUMENT_FORMAT_IDS.opengeneProject
    ? PROJECT_LIMITS.maxContainerBytes
    : FORMAT_LIMITS.maxFileBytes;
}
