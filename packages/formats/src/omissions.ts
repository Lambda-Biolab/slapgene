/**
 * Shared omission diagnostics for flat-file writers.
 *
 * A codec must never silently discard annotations it cannot represent. Each
 * writer reports the categories it drops; the repository also reports History
 * separately because that warning is format-independent.
 */
import type { Diagnostic, MoleculeDocument } from "@slapgene/core";

import { warning } from "./diagnostics.js";

export interface FlatFileOmissionOptions {
  /** Diagnostic code prefix, for example `codec.fasta`. */
  readonly codePrefix: string;
  /** Metadata key owned by this format; any other key is foreign. */
  readonly metadataKey: string;
  /** EMBL writes features; FASTA and FASTQ do not. */
  readonly featuresPreserved: boolean;
}

/** One omission category, present only when the document carries that content. */
interface Omission {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

function countOmission(
  count: number,
  code: string,
  path: string,
  noun: string,
  ids: boolean,
): Omission | null {
  if (count === 0) {
    return null;
  }
  const stableIds = ids ? ", including their stable IDs," : "";
  return {
    code,
    path,
    message: `${String(count)} ${noun}${stableIds} are not representable in this format and are omitted`,
  };
}

function metadataOmission(document: MoleculeDocument, metadataKey: string): Omission | null {
  const foreignMetadata = Object.keys(document.metadata).filter((key) => key !== metadataKey);
  if (foreignMetadata.length === 0) {
    return null;
  }
  return {
    code: "metadata-omitted",
    path: "$.metadata",
    message: `Metadata keys ${foreignMetadata.map((key) => JSON.stringify(key)).join(", ")} are not representable in this format and are omitted`,
  };
}

function methylationOmission(document: MoleculeDocument): Omission | null {
  const { dam, dcm, ecoki } = document.methylation;
  if (!dam && !dcm && !ecoki) {
    return null;
  }
  return {
    code: "methylation-omitted",
    path: "$.methylation",
    message: "Dam/Dcm/EcoKI methylation flags are not representable in this format and are omitted",
  };
}

function collectOmissions(
  document: MoleculeDocument,
  options: FlatFileOmissionOptions,
): Omission[] {
  const candidates: (Omission | null)[] = [
    options.featuresPreserved
      ? null
      : countOmission(
          document.features.length,
          "features-omitted",
          "$.features",
          "feature records",
          false,
        ),
    countOmission(document.primers.length, "primers-omitted", "$.primers", "primer records", true),
    countOmission(
      document.translations.length,
      "translations-omitted",
      "$.translations",
      "translation records",
      true,
    ),
    countOmission(
      document.editMarkers.length,
      "edit-markers-omitted",
      "$.editMarkers",
      "edit markers",
      false,
    ),
    methylationOmission(document),
    countOmission(
      document.provenance.length,
      "provenance-omitted",
      "$.provenance",
      "provenance records",
      false,
    ),
    metadataOmission(document, options.metadataKey),
  ];
  return candidates.filter((omission): omission is Omission => omission !== null);
}

export function flatFileOmissionDiagnostics(
  document: MoleculeDocument,
  options: FlatFileOmissionOptions,
): Diagnostic[] {
  return collectOmissions(document, options).map((omission) =>
    warning(`${options.codePrefix}.${omission.code}`, omission.path, omission.message),
  );
}
