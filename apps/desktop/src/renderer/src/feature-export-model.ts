/**
 * Tabular feature export: the pure text and the suggested file name.
 *
 * `Features ▸ Export Feature Data…` writes one row per feature with an
 * independent set of columns. The model has no filesystem or IPC access: the
 * dialog collects a `FeatureExportSelection`, this module turns it into the
 * exact bytes plus the file name the save dialog proposes, and the shell layer
 * chooses the path and writes the text.
 *
 * No header row is written; SnapGene's export is data rows only. The location
 * column reuses the core segment order and the shared 0-based half-open to
 * 1-based inclusive conversion, then writes SnapGene's own notation:
 * `start..end` for one segment, `join(a..b,c..d)` for a join and for a circular
 * wrap in the stored segment order. A non-single location is never flattened
 * to its outer bounds.
 *
 * The directionality column is the feature's recorded `strand`. Core records one
 * strand for the whole location, so a joined location cannot be mixed: the
 * recorded strand applies to every segment and is written once. A
 * single-stranded molecule has no complementary strand to orient against, so
 * every row writes `none`.
 *
 * Suggested names reuse the rule the document save/export paths already apply
 * in main (`[^A-Za-z0-9._-]+` becomes `_`), so the tabular export does not
 * invent a second sanitisation.
 */
import type { Feature, FeatureLocation, MoleculeDocument } from "@slapgene/core";
import { FEATURE_EXPORT_FILE_NAME_CHARACTER_LIMIT } from "../../shared/ipc";
import { totalLocationLength, uiSegmentsFromLocation } from "./feature-edit-model";

/** The columns in the order they are written, independent of checkbox order. */
export const FEATURE_EXPORT_COLUMNS = Object.freeze([
  "name",
  "location",
  "size",
  "directionality",
  "type",
] as const);
export type FeatureExportColumn = (typeof FEATURE_EXPORT_COLUMNS)[number];

export const FEATURE_EXPORT_COLUMN_LABELS: Readonly<Record<FeatureExportColumn, string>> =
  Object.freeze({
    name: "Feature name",
    location: "Location",
    size: "Size (bp)",
    directionality: "Directionality",
    type: "Type",
  });

/** The reviewed dialog opens with Feature name and Location checked. */
export const DEFAULT_FEATURE_EXPORT_COLUMNS: readonly FeatureExportColumn[] = Object.freeze([
  "name",
  "location",
]);

export type FeatureExportDelimiter = "tab" | "comma";

export const FEATURE_EXPORT_DELIMITERS: readonly FeatureExportDelimiter[] = Object.freeze([
  "tab",
  "comma",
]);

export const FEATURE_EXPORT_DELIMITER_CHARACTER: Readonly<Record<FeatureExportDelimiter, string>> =
  Object.freeze({ tab: "\t", comma: "," });

export const FEATURE_EXPORT_DELIMITER_LABELS: Readonly<Record<FeatureExportDelimiter, string>> =
  Object.freeze({
    tab: "Tab-delimited values",
    comma: "Comma-separated values",
  });

export const FEATURE_EXPORT_FILE_EXTENSIONS: Readonly<Record<FeatureExportDelimiter, string>> =
  Object.freeze({ tab: ".txt", comma: ".csv" });

/** The save sheet names the source document: `Features from <document>`. */
export const FEATURE_EXPORT_FILE_PREFIX = "Features from ";

/** How many serialised rows the dialog previews. */
export const FEATURE_EXPORT_PREVIEW_ROW_LIMIT = 5;

export interface FeatureExportSelection {
  readonly columns: readonly FeatureExportColumn[];
  readonly delimiter: FeatureExportDelimiter;
}

export interface FeatureExportPlan {
  /** The selected columns in canonical write order, duplicates removed. */
  readonly columns: readonly FeatureExportColumn[];
  readonly delimiter: FeatureExportDelimiter;
  /** One row per feature, one cell per column, before delimiter escaping. */
  readonly rows: readonly (readonly string[])[];
  /** The exact text to write; non-empty results end in exactly one newline. */
  readonly text: string;
  readonly suggestedFileName: string;
  readonly rowCount: number;
}

export type FeatureExportResult =
  | { readonly ok: true; readonly plan: FeatureExportPlan }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * SnapGene location notation on the 1-based inclusive axis.
 *
 * A single segment is `379..395`. A joined location and a circular wrap both
 * use `join(...)`; the wrap keeps the two segments in the order the document
 * stores them, so the origin-crossing shape survives.
 */
export function formatFeatureExportLocation(location: FeatureLocation): string {
  const segments = uiSegmentsFromLocation(location).map(
    (segment) => `${String(segment.start)}..${String(segment.end)}`,
  );
  if (location.kind === "single") return segments[0] ?? "";
  return `join(${segments.join(",")})`;
}

/**
 * The directionality cell: `forward` or `reverse` from the feature's recorded
 * strand, or `none` on a single-stranded molecule. See the module comment for
 * why a joined location is not mixed.
 */
export function featureExportDirectionality(document: MoleculeDocument, feature: Feature): string {
  return document.strandedness === "single" ? "none" : feature.strand;
}

/**
 * Quote a cell only when it would otherwise break the row: the active
 * delimiter, a double quote, or a line break. Embedded quotes are doubled. A
 * comma-separated export therefore keeps a comma in a feature name inside one
 * quoted cell instead of splitting it into two.
 */
export function escapeFeatureExportCell(value: string, delimiter: FeatureExportDelimiter): string {
  const symbol = FEATURE_EXPORT_DELIMITER_CHARACTER[delimiter];
  const needsQuoting = value.includes(symbol) || value.includes('"') || /[\r\n]/u.test(value);
  if (!needsQuoting) return value;
  return `"${value.replace(/"/gu, '""')}"`;
}

/** Serialise one row; the same escaping applies to the full text and the preview. */
export function serialiseFeatureExportRow(
  cells: readonly string[],
  delimiter: FeatureExportDelimiter,
): string {
  return cells
    .map((cell) => escapeFeatureExportCell(cell, delimiter))
    .join(FEATURE_EXPORT_DELIMITER_CHARACTER[delimiter]);
}

/**
 * The document-name sanitisation every save/export path already applies. A
 * display name is free text; a file name is not, so the same substitution is
 * reused rather than redefined.
 */
export function sanitiseExportFileStem(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/gu, "_");
}

/**
 * Keep the sanitised stem inside the save channel's base-name bound. The stem
 * is ASCII after sanitisation, so the character count is also the byte count,
 * and the extension is always preserved.
 */
function boundedExportFileStem(stem: string, delimiter: FeatureExportDelimiter): string {
  const extension = FEATURE_EXPORT_FILE_EXTENSIONS[delimiter];
  const maximumStemLength =
    FEATURE_EXPORT_FILE_NAME_CHARACTER_LIMIT - FEATURE_EXPORT_FILE_PREFIX.length - extension.length;
  return stem.slice(0, Math.max(0, maximumStemLength));
}

/**
 * `Features from <sanitised document name>` plus the format's extension, kept
 * inside the length the main save channel accepts.
 */
export function suggestFeatureExportFileName(
  documentName: string,
  delimiter: FeatureExportDelimiter,
): string {
  const stem = boundedExportFileStem(sanitiseExportFileStem(documentName), delimiter);
  return `${FEATURE_EXPORT_FILE_PREFIX}${stem}${FEATURE_EXPORT_FILE_EXTENSIONS[delimiter]}`;
}

function columnValue(
  document: MoleculeDocument,
  feature: Feature,
  column: FeatureExportColumn,
): string {
  switch (column) {
    case "name":
      return feature.name;
    case "location":
      return formatFeatureExportLocation(feature.location);
    case "size":
      return String(totalLocationLength(feature.location));
    case "directionality":
      return featureExportDirectionality(document, feature);
    case "type":
      return feature.type;
  }
}

/**
 * Build the export text and the suggested file name.
 *
 * The selection is a set: columns are written in `FEATURE_EXPORT_COLUMNS`
 * order and duplicates collapse. An empty column set or a document with no
 * features refuses by name so the dialog can disable OK with a readable reason
 * instead of writing an empty or meaningless file. The document is read only;
 * no array or object it owns is mutated.
 */
export function buildFeatureExport(
  document: MoleculeDocument,
  selection: FeatureExportSelection,
): FeatureExportResult {
  const columns = FEATURE_EXPORT_COLUMNS.filter((column) => selection.columns.includes(column));
  if (columns.length === 0) {
    return {
      ok: false,
      code: "feature-export.no-columns",
      message: "Choose at least one column to export.",
    };
  }
  if (document.features.length === 0) {
    return {
      ok: false,
      code: "feature-export.no-features",
      message: "This document has no features to export.",
    };
  }

  const rows = document.features.map((feature) =>
    columns.map((column) => columnValue(document, feature, column)),
  );
  const text = `${rows
    .map((row) => serialiseFeatureExportRow(row, selection.delimiter))
    .join("\n")}\n`;

  return {
    ok: true,
    plan: {
      columns,
      delimiter: selection.delimiter,
      rows,
      text,
      suggestedFileName: suggestFeatureExportFileName(document.name, selection.delimiter),
      rowCount: rows.length,
    },
  };
}
