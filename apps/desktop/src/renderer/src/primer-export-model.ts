/**
 * Tabular primer-order export: the pure text and the suggested file name.
 *
 * `Primers ▸ Export Primer Data…` writes one row per primer with a fixed column
 * set. The model has no filesystem or IPC access: it turns the document into the
 * exact bytes plus the file name the save dialog proposes, and the shell layer
 * chooses the path and writes the text.
 *
 * The primer sequence is written verbatim. A core primer sequence is already the
 * full 5'→3' orderable oligo, so a reverse primer is never reverse-complemented
 * here; that would order the template strand instead of the oligo.
 *
 * Tm and GC come only from the recorded preparation facts (`metadata.gibson`).
 * A plain primer without them exports an empty cell rather than an invented
 * value. The direction comes from the recorded binding strand, falling back to
 * the SnapGene bound-strand convention; an unknown strand exports empty.
 *
 * No header row is written, matching the feature export. Suggested names reuse
 * the same document-name sanitisation and base-name bound.
 */
import type { MoleculeDocument, Primer } from "@slapgene/core";
import { PRIMER_EXPORT_FILE_NAME_CHARACTER_LIMIT } from "../../shared/ipc";
import { sanitiseExportFileStem, serialiseFeatureExportRow } from "./feature-export-model";

/** The columns in the order they are written. */
const PRIMER_EXPORT_COLUMNS = Object.freeze([
  "name",
  "sequence",
  "direction",
  "length",
  "tm",
  "gc",
  "binding",
] as const);
type PrimerExportColumn = (typeof PRIMER_EXPORT_COLUMNS)[number];

const PRIMER_EXPORT_FILE_PREFIX = "Primers from ";
const PRIMER_EXPORT_FILE_EXTENSION = ".txt";

interface PrimerExportPlan {
  readonly columns: readonly PrimerExportColumn[];
  /** One row per primer, one cell per column, before delimiter escaping. */
  readonly rows: readonly (readonly string[])[];
  /** The exact text to write; non-empty results end in exactly one newline. */
  readonly text: string;
  readonly suggestedFileName: string;
  readonly rowCount: number;
}

type PrimerExportResult =
  | { readonly ok: true; readonly plan: PrimerExportPlan }
  | { readonly ok: false; readonly code: string; readonly message: string };

type JsonObject = { readonly [key: string]: unknown };

function metadataObject(metadata: JsonObject, key: string): JsonObject | null {
  const value = metadata[key];
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function metadataText(metadata: JsonObject, key: string): string | null {
  const value = metadata[key];
  return typeof value === "string" ? value : null;
}

function metadataNumber(metadata: JsonObject, key: string): number | null {
  const value = metadata[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * `Forward`/`Reverse` from the recorded binding strand, or empty when neither
 * the core `metadata.binding` nor the SnapGene bound-strand convention names one.
 */
function primerExportDirection(primer: Primer): string {
  const metadata = primer.metadata;
  const binding = metadataObject(metadata, "binding");
  const strand = binding === null ? null : metadataText(binding, "strand");
  if (strand === "forward") return "Forward";
  if (strand === "reverse") return "Reverse";
  const snapgene = metadataObject(metadata, "snapgene");
  const bindingSite = snapgene === null ? null : metadataObject(snapgene, "bindingSite");
  const boundStrand = bindingSite === null ? null : metadataText(bindingSite, "boundStrand");
  if (boundStrand === "0") return "Forward";
  if (boundStrand === "1") return "Reverse";
  return "";
}

/**
 * The 1-based inclusive product span the primer binds, from the core 0-based
 * half-open `metadata.binding`. Empty when absent or not a valid span.
 */
function primerExportBinding(primer: Primer): string {
  const binding = metadataObject(primer.metadata, "binding");
  if (binding === null) return "";
  const start = metadataNumber(binding, "start");
  const end = metadataNumber(binding, "end");
  if (start === null || end === null || !Number.isInteger(start) || !Number.isInteger(end)) {
    return "";
  }
  if (start < 0 || end <= start) return "";
  return `${String(start + 1)}-${String(end)}`;
}

function celsius(value: number | null): string {
  return value === null ? "" : `${value.toFixed(1)} °C`;
}

function percent(value: number | null): string {
  return value === null ? "" : `${value.toFixed(1)}%`;
}

function columnValue(primer: Primer, column: PrimerExportColumn): string {
  const gibson = metadataObject(primer.metadata, "gibson");
  switch (column) {
    case "name":
      return primer.name;
    case "sequence":
      return primer.sequence;
    case "direction":
      return primerExportDirection(primer);
    case "length":
      return String(primer.sequence.length);
    case "tm":
      return celsius(gibson === null ? null : metadataNumber(gibson, "annealingTmCelsius"));
    case "gc":
      return percent(gibson === null ? null : metadataNumber(gibson, "gcPercent"));
    case "binding":
      return primerExportBinding(primer);
  }
}

/**
 * `Primers from <sanitised document name>.txt`, kept inside the base-name bound
 * the save channel accepts.
 */
function suggestPrimerExportFileName(documentName: string): string {
  const maximumStemLength =
    PRIMER_EXPORT_FILE_NAME_CHARACTER_LIMIT -
    PRIMER_EXPORT_FILE_PREFIX.length -
    PRIMER_EXPORT_FILE_EXTENSION.length;
  const stem = sanitiseExportFileStem(documentName).slice(0, Math.max(0, maximumStemLength));
  return `${PRIMER_EXPORT_FILE_PREFIX}${stem}${PRIMER_EXPORT_FILE_EXTENSION}`;
}

/**
 * Build the primer-order text and the suggested file name.
 *
 * A document with no primers refuses by name instead of writing an empty file;
 * that is what keeps an all-direct assembly, which has no designed oligos, from
 * producing a fictional order. The document is read only.
 */
export function buildPrimerExport(document: MoleculeDocument): PrimerExportResult {
  if (document.primers.length === 0) {
    return {
      ok: false,
      code: "primer-export.no-primers",
      message: "This document has no primers to export.",
    };
  }

  const rows = document.primers.map((primer) =>
    PRIMER_EXPORT_COLUMNS.map((column) => columnValue(primer, column)),
  );
  const text = `${rows.map((row) => serialiseFeatureExportRow(row, "tab")).join("\n")}\n`;

  return {
    ok: true,
    plan: {
      columns: PRIMER_EXPORT_COLUMNS,
      rows,
      text,
      suggestedFileName: suggestPrimerExportFileName(document.name),
      rowCount: rows.length,
    },
  };
}
