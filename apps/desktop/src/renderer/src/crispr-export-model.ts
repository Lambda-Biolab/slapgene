/**
 * TSV export for the CRISPR guide table.
 *
 * The exported file is the visible table: the same columns in the same order,
 * the same formatters for every number, and the rows in the order the caller
 * supplies (the dialog passes its filtered and sorted rows). This module never
 * enumerates a guide, scores it, or re-sorts the table, so the file cannot
 * disagree with what the user sees.
 *
 * A TSV cell cannot carry a tab or a line break. Rather than quoting, this
 * module replaces each tab, carriage return and newline with one space; the
 * file therefore has exactly one line per guide and one tab between columns.
 */
import { CRISPR_EXPORT_FILE_NAME_CHARACTER_LIMIT } from "../../shared/ipc";
import { formatEfficacy, formatGcPercent, type GuideRow } from "./crispr-model";

const GUIDE_FILE_SUFFIX = " guides.tsv";
const MAX_STEM_LENGTH = CRISPR_EXPORT_FILE_NAME_CHARACTER_LIMIT - GUIDE_FILE_SUFFIX.length;

/** The dialog's visible column labels, left to right. */
export const GUIDE_TSV_COLUMNS = [
  "Spacer",
  "PAM",
  "Position",
  "Strand",
  "GC %",
  "Poly-T",
  "Efficacy",
  "GC score",
  "Poly-T penalty",
  "Seed",
  "PAM-proximal",
  "Self-complement",
  "Homopolymer",
] as const;

/** The named refusal when the filtered table has nothing to write. */
export const GUIDE_TSV_EMPTY_CODE = "crispr.export-empty" as const;

export interface GuideTsvOptions {
  /** The active document's name; only the suggested file name uses it. */
  readonly documentName: string;
}

export interface GuideTsvSuccess {
  readonly ok: true;
  /** Header plus one line per row, newline-terminated, no quoting. */
  readonly text: string;
  readonly rowCount: number;
  readonly suggestedFileName: string;
}

export interface GuideTsvRefusal {
  readonly ok: false;
  readonly code: typeof GUIDE_TSV_EMPTY_CODE;
  readonly message: string;
}

export type GuideTsvResult = GuideTsvSuccess | GuideTsvRefusal;

const EMPTY_GUIDE_TSV_MESSAGE =
  "The guide table has no rows to export. Adjust the filters or scan a scope that contains a PAM site, then export again.";

/**
 * Suggest `<document name> guides.tsv`, sanitised by the existing document
 * naming rule: every run outside `A-Z a-z 0-9 . _ -` becomes one underscore.
 * An empty or all-underscore sanitised name falls back to `document` so the
 * dialog never offers a bare leading space. The stem is bounded to leave the
 * suffix inside the save channel's base-name limit, so a long document name
 * cannot make the channel refuse its own suggestion.
 */
export function suggestedGuideFileName(documentName: string): string {
  const sanitised = documentName.replace(/[^A-Za-z0-9._-]+/gu, "_");
  const base = sanitised.length === 0 || /^_+$/u.test(sanitised) ? "document" : sanitised;
  return `${base.slice(0, MAX_STEM_LENGTH)}${GUIDE_FILE_SUFFIX}`;
}

/** One cell, with every character that would break the TSV shape replaced. */
function cell(value: string | number): string {
  return String(value).replace(/[\t\r\n]/gu, " ");
}

function guideCells(row: GuideRow): readonly string[] {
  return [
    cell(row.spacer),
    cell(row.pam),
    cell(row.position),
    cell(row.strand),
    cell(formatGcPercent(row.gcPercent)),
    cell(row.polyT ? "yes" : "no"),
    cell(formatEfficacy(row.efficacy.total)),
    cell(formatEfficacy(row.efficacy.gcScore)),
    cell(formatEfficacy(row.efficacy.polyTPenalty)),
    cell(formatEfficacy(row.efficacy.seedScore)),
    cell(formatEfficacy(row.efficacy.pamProximalScore)),
    cell(formatEfficacy(row.efficacy.selfComplementPenalty)),
    cell(formatEfficacy(row.efficacy.homopolymerPenalty)),
  ];
}

/**
 * Build the guide-table TSV from already filtered and sorted rows.
 *
 * Zero rows is a named refusal, not an empty file: the dialog disables the
 * action and shows the same message as its reason.
 */
export function buildGuideTsv(rows: readonly GuideRow[], options: GuideTsvOptions): GuideTsvResult {
  if (rows.length === 0) {
    return {
      ok: false,
      code: GUIDE_TSV_EMPTY_CODE,
      message: EMPTY_GUIDE_TSV_MESSAGE,
    };
  }
  const lines = [GUIDE_TSV_COLUMNS.join("\t"), ...rows.map((row) => guideCells(row).join("\t"))];
  return {
    ok: true,
    text: `${lines.join("\n")}\n`,
    rowCount: rows.length,
    suggestedFileName: suggestedGuideFileName(options.documentName),
  };
}
