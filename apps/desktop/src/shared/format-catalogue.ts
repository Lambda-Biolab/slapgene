/**
 * Single source of truth for desktop format selection.
 *
 * File extension detection, open/save dialog filters, the export chooser and
 * the batch dialog all read this catalogue. The preservation/omission lists
 * mirror the repository contract in `@slapgene/formats`; a unit test compares
 * them with the real `RepositoryCapabilities` objects so a drift fails the
 * build instead of being shown to the user.
 *
 * The module stays data-only (no codec import) because it is bundled into the
 * sandboxed preload as part of `shared/**`.
 */
import type { PreservationFeature } from "@slapgene/core";

import { DOCUMENT_FORMAT_IDS, type DocumentFormatId } from "./ipc";

export interface FormatCatalogueEntry {
  readonly formatId: DocumentFormatId;
  readonly label: string;
  /** Lower-case extensions with the leading dot; the first entry is primary. */
  readonly extensions: readonly string[];
  readonly importable: boolean;
  readonly exportable: boolean;
  readonly batchSource: boolean;
  readonly batchTarget: boolean;
  readonly preserves: readonly PreservationFeature[];
  readonly omissions: readonly PreservationFeature[];
}

export const FORMAT_CATALOGUE: readonly FormatCatalogueEntry[] = Object.freeze([
  {
    formatId: DOCUMENT_FORMAT_IDS.snapgeneDna,
    label: "SnapGene DNA (.dna)",
    extensions: [".dna"],
    importable: true,
    exportable: true,
    batchSource: true,
    batchTarget: true,
    preserves: ["feature-ids", "primer-ids", "qualifiers", "unknown-metadata", "methylation"],
    omissions: [
      "primer-preparation-metadata",
      "translation-ids",
      "history",
      "provenance",
      "edit-markers",
    ],
  },
  {
    formatId: DOCUMENT_FORMAT_IDS.genbank,
    label: "GenBank (.gb)",
    extensions: [".gb", ".gbk", ".genbank"],
    importable: true,
    exportable: true,
    batchSource: true,
    batchTarget: true,
    preserves: ["feature-ids", "qualifiers", "unknown-metadata"],
    omissions: [
      "primer-ids",
      "primer-preparation-metadata",
      "translation-ids",
      "history",
      "methylation",
      "provenance",
      "edit-markers",
    ],
  },
  {
    formatId: DOCUMENT_FORMAT_IDS.fasta,
    label: "FASTA (.fasta)",
    extensions: [".fasta", ".fa", ".fas", ".fna"],
    importable: true,
    exportable: true,
    batchSource: true,
    batchTarget: true,
    preserves: ["unknown-metadata"],
    omissions: [
      "feature-ids",
      "primer-ids",
      "primer-preparation-metadata",
      "translation-ids",
      "qualifiers",
      "history",
      "methylation",
      "provenance",
      "edit-markers",
    ],
  },
  {
    formatId: DOCUMENT_FORMAT_IDS.fastq,
    label: "FASTQ (.fastq)",
    extensions: [".fastq", ".fq"],
    importable: true,
    exportable: true,
    batchSource: true,
    batchTarget: true,
    preserves: ["unknown-metadata"],
    omissions: [
      "feature-ids",
      "primer-ids",
      "primer-preparation-metadata",
      "translation-ids",
      "qualifiers",
      "history",
      "methylation",
      "provenance",
      "edit-markers",
    ],
  },
  {
    formatId: DOCUMENT_FORMAT_IDS.embl,
    label: "EMBL (.embl)",
    extensions: [".embl", ".emb"],
    importable: true,
    exportable: true,
    batchSource: true,
    batchTarget: true,
    preserves: ["feature-ids", "qualifiers", "unknown-metadata"],
    omissions: [
      "primer-ids",
      "primer-preparation-metadata",
      "translation-ids",
      "history",
      "methylation",
      "provenance",
      "edit-markers",
    ],
  },
  // Import-only: bare residues have no writer, so a plain-text file is opened
  // and then saved through Save As to a molecule format. It is not a batch
  // source or target either, and its omissions mirror `PLAIN_TEXT_CAPABILITIES`.
  {
    formatId: DOCUMENT_FORMAT_IDS.plainText,
    label: "Plain text sequence (.txt)",
    extensions: [".txt", ".seq"],
    importable: true,
    exportable: false,
    batchSource: false,
    batchTarget: false,
    preserves: [],
    omissions: [
      "feature-ids",
      "primer-ids",
      "primer-preparation-metadata",
      "translation-ids",
      "qualifiers",
      "unknown-metadata",
      "history",
      "methylation",
      "provenance",
      "edit-markers",
    ],
  },
  {
    formatId: DOCUMENT_FORMAT_IDS.opengeneProject,
    label: "SlapGene project (.sdna)",
    extensions: [".sdna"],
    importable: true,
    exportable: true,
    batchSource: true,
    batchTarget: true,
    preserves: [
      "feature-ids",
      "primer-ids",
      "primer-preparation-metadata",
      "translation-ids",
      "qualifiers",
      "unknown-metadata",
      "history",
      "methylation",
      "provenance",
      "edit-markers",
    ],
    omissions: [],
  },
] as const);

const BY_FORMAT_ID: Readonly<Record<DocumentFormatId, FormatCatalogueEntry>> = Object.freeze(
  Object.fromEntries(FORMAT_CATALOGUE.map((entry) => [entry.formatId, entry])) as Record<
    DocumentFormatId,
    FormatCatalogueEntry
  >,
);

export function formatCatalogueEntry(formatId: DocumentFormatId): FormatCatalogueEntry {
  const entry = BY_FORMAT_ID[formatId];
  if (entry === undefined) {
    throw new RangeError(`Unknown document format ${JSON.stringify(formatId)}`);
  }
  return entry;
}

export const FORMAT_LABELS: Readonly<Record<DocumentFormatId, string>> = Object.freeze(
  Object.fromEntries(FORMAT_CATALOGUE.map((entry) => [entry.formatId, entry.label])) as Record<
    DocumentFormatId,
    string
  >,
);

export const IMPORT_FORMATS: readonly DocumentFormatId[] = Object.freeze(
  FORMAT_CATALOGUE.filter((entry) => entry.importable).map((entry) => entry.formatId),
);

export const EXPORT_FORMATS: readonly DocumentFormatId[] = Object.freeze(
  FORMAT_CATALOGUE.filter((entry) => entry.exportable).map((entry) => entry.formatId),
);

export const BATCH_SOURCE_FORMATS: readonly DocumentFormatId[] = Object.freeze(
  FORMAT_CATALOGUE.filter((entry) => entry.batchSource).map((entry) => entry.formatId),
);

export const BATCH_TARGET_FORMATS: readonly DocumentFormatId[] = Object.freeze(
  FORMAT_CATALOGUE.filter((entry) => entry.batchTarget).map((entry) => entry.formatId),
);

/** Primary extension, including the leading dot. */
export function primaryExtension(formatId: DocumentFormatId): string {
  return formatCatalogueEntry(formatId).extensions[0] ?? "";
}

export function formatExtensions(formatId: DocumentFormatId): readonly string[] {
  return formatCatalogueEntry(formatId).extensions;
}

export const CAPABILITY_LABELS: Readonly<Record<PreservationFeature, string>> = Object.freeze({
  "feature-ids": "feature ids",
  "primer-ids": "primers",
  "primer-preparation-metadata": "primer preparation metadata",
  "translation-ids": "translations",
  qualifiers: "qualifiers",
  "unknown-metadata": "unknown metadata",
  history: "history",
  methylation: "methylation",
  provenance: "provenance",
  "edit-markers": "edit markers",
});

export function capabilityLabels(features: readonly PreservationFeature[]): readonly string[] {
  return features.map((feature) => CAPABILITY_LABELS[feature]);
}
