/**
 * Molecule-document dispatcher.
 *
 * One entry point for "open this file as molecule records". The desktop main
 * process calls this with the file bytes and the format it resolved, so the
 * renderer never parses a molecule file and a multi-record file opens record by
 * record instead of all-or-nothing.
 *
 * The text formats delegate to the G12a multi-record parsers first, which keeps
 * ids, names and diagnostics identical for a valid file. Only when the whole
 * file is refused does the dispatcher split it with the same exported record
 * splitters and re-parse each chunk with the single-record parser, so one
 * malformed record no longer hides the others. Per-record failures are reported
 * alongside the whole-file diagnostics, which still carry cross-record errors
 * such as a duplicate accession or a mixed-molecule FASTA.
 *
 * File-level conditions stay hard failures because no record can be salvaged:
 * empty or oversized input, an undecodable file, forbidden control bytes, and
 * input with no record boundary at all.
 */
import type { Diagnostic, MoleculeDocument } from "@slapgene/core";

import { diagnostic, fail, succeed, type CodecResult } from "./diagnostics.js";
import { parseEmbl, parseEmblDocuments, splitEmblRecords } from "./embl.js";
import { parseFasta, parseFastaDocuments, splitFastaRecords } from "./fasta.js";
import { parseGenbank, parseGenbankDocuments, splitGenbankRecords } from "./genbank.js";
import { FORMAT_LIMITS } from "./limits.js";
import { parseSnapGeneDna } from "./snapgene.js";

export const MOLECULE_DOCUMENT_FORMAT_IDS = Object.freeze({
  snapgeneDna: "snapgene-dna",
  genbank: "genbank",
  fasta: "fasta",
  embl: "embl",
} as const);

export type MoleculeDocumentFormatId =
  (typeof MOLECULE_DOCUMENT_FORMAT_IDS)[keyof typeof MOLECULE_DOCUMENT_FORMAT_IDS];

export interface MoleculeRecordEntry {
  /** 0-based position of the record in the file. */
  readonly index: number;
  readonly document: MoleculeDocument;
}

export interface MoleculeRecordFailure {
  readonly index: number;
  /** First error diagnostic's code, e.g. `codec.genbank.invalid-residues`. */
  readonly code: string;
  /** First error diagnostic's message. */
  readonly message: string;
  readonly diagnostics: readonly Diagnostic[];
}

export interface MoleculeDocumentSet {
  readonly formatId: MoleculeDocumentFormatId;
  readonly records: readonly MoleculeRecordEntry[];
  readonly failures: readonly MoleculeRecordFailure[];
  /** File-level diagnostics, including a whole-file parse error. */
  readonly diagnostics: readonly Diagnostic[];
}

export interface MoleculeDocumentsOptions {
  readonly documentId: string;
  readonly revision: number;
}

/** The file-level guards the per-record fallback must never bypass. */
// eslint-disable-next-line no-control-regex -- the guard's job is to find the C0 controls a record must not contain
const FORBIDDEN_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u;

const ACCEPTED_FORMAT_IDS: readonly string[] = Object.values(MOLECULE_DOCUMENT_FORMAT_IDS);

interface RecordParseOptions {
  readonly documentId: string;
  readonly revision: number;
}

interface TextFormatDelegate {
  readonly split: (text: string) => string[];
  /** True when a chunk from `split` is a record rather than a preamble fragment. */
  readonly isRecordChunk: (chunk: string) => boolean;
  readonly parseDocuments: (
    text: string,
    options: RecordParseOptions,
  ) => CodecResult<readonly MoleculeDocument[]>;
  readonly parseRecord: (
    text: string,
    options: RecordParseOptions,
  ) => CodecResult<MoleculeDocument>;
}

type TextFormatId = Exclude<MoleculeDocumentFormatId, "snapgene-dna">;

/**
 * Each text format reuses one splitter for the whole file and the fallback, so
 * the two paths cannot disagree about where a record starts.
 */
const TEXT_FORMAT_DELEGATES: Readonly<Record<TextFormatId, TextFormatDelegate>> = Object.freeze({
  genbank: {
    split: splitGenbankRecords,
    isRecordChunk: (chunk: string) => /^LOCUS\b/u.test(chunk),
    parseDocuments: parseGenbankDocuments,
    parseRecord: parseGenbank,
  },
  fasta: {
    split: splitFastaRecords,
    isRecordChunk: (chunk: string) => /^[ \t]*>/u.test(chunk),
    parseDocuments: parseFastaDocuments,
    parseRecord: parseFasta,
  },
  embl: {
    split: splitEmblRecords,
    isRecordChunk: (chunk: string) => /^ID\b/u.test(chunk),
    parseDocuments: parseEmblDocuments,
    parseRecord: parseEmbl,
  },
});

function recordDocumentId(base: string, index: number, total: number): string {
  return total === 1 ? base : `${base}:${String(index + 1)}`;
}

/**
 * True when the failure is a property of the file rather than of one record.
 * The multi-record parser already produced the format-specific diagnostic; this
 * check only decides that the per-record fallback must not run.
 */
function isFileLevelFailure(text: string): boolean {
  if (text.length === 0) {
    return true;
  }
  if (new TextEncoder().encode(text).length > FORMAT_LIMITS.maxFileBytes) {
    return true;
  }
  return FORBIDDEN_CONTROL.test(text);
}

function decodeText(input: Uint8Array, formatId: MoleculeDocumentFormatId): CodecResult<string> {
  try {
    return succeed(new TextDecoder("utf-8", { fatal: true }).decode(input));
  } catch {
    return fail([
      diagnostic(
        "codec.documents.undecodable",
        "$",
        `File bytes are not valid UTF-8 and cannot be read as ${JSON.stringify(formatId)}`,
      ),
    ]);
  }
}

/**
 * A control byte is never a biological value. GenBank and EMBL refuse it while
 * parsing; FASTA ignores header/comment bytes, so the success path checks the
 * whole text as well. Refusing here keeps the dispatcher's file-level guard
 * true even when every record would otherwise parse.
 */
function forbiddenControlFailure(
  text: string,
  formatId: TextFormatId,
): CodecResult<MoleculeDocumentSet> | null {
  const forbidden = FORBIDDEN_CONTROL.exec(text);
  if (forbidden === null) {
    return null;
  }
  const codePoint = forbidden[0]?.codePointAt(0) ?? 0;
  return fail([
    diagnostic(
      `codec.${formatId}.invalid-residues`,
      "$",
      `File contains control character U+${codePoint.toString(16).padStart(4, "0").toUpperCase()}`,
    ),
  ]);
}

/** Re-parse each chunk so one malformed record does not hide the others. */
function salvageTextRecords(
  chunks: readonly string[],
  options: MoleculeDocumentsOptions,
  delegate: TextFormatDelegate,
): Pick<MoleculeDocumentSet, "records" | "failures"> {
  const records: MoleculeRecordEntry[] = [];
  const failures: MoleculeRecordFailure[] = [];
  for (const [index, chunk] of chunks.entries()) {
    const parsedRecord = delegate.parseRecord(chunk, {
      documentId: recordDocumentId(options.documentId, index, chunks.length),
      revision: options.revision,
    });
    if (parsedRecord.ok) {
      records.push({ index, document: parsedRecord.value });
      continue;
    }
    const first =
      parsedRecord.diagnostics.find((entry) => entry.severity === "error") ??
      parsedRecord.diagnostics[0];
    failures.push({
      index,
      code: first?.code ?? "codec.documents.record-unreadable",
      message: first?.message ?? "Record could not be read",
      diagnostics: parsedRecord.diagnostics,
    });
  }
  return { records, failures };
}

function collectTextRecords(
  text: string,
  formatId: TextFormatId,
  options: MoleculeDocumentsOptions,
): CodecResult<MoleculeDocumentSet> {
  const delegate = TEXT_FORMAT_DELEGATES[formatId];
  const parsed = delegate.parseDocuments(text, options);
  if (parsed.ok) {
    const controlFailure = forbiddenControlFailure(text, formatId);
    if (controlFailure !== null) {
      return controlFailure;
    }
    return succeed(
      {
        formatId,
        records: parsed.value.map((document, index) => ({ index, document })),
        failures: [],
        diagnostics: parsed.diagnostics,
      },
      parsed.diagnostics,
    );
  }
  if (isFileLevelFailure(text)) {
    return fail(parsed.diagnostics);
  }
  const chunks = delegate.split(text);
  if (!chunks.some((chunk) => delegate.isRecordChunk(chunk))) {
    // No boundary anywhere, so there is no record to salvage; the whole-file
    // refusal is the answer.
    return fail(parsed.diagnostics);
  }
  // The whole-file refusal stays visible: it is the only place a cross-record
  // error (duplicate accession, mixed molecule) can appear.
  return succeed(
    {
      formatId,
      ...salvageTextRecords(chunks, options, delegate),
      diagnostics: parsed.diagnostics,
    },
    parsed.diagnostics,
  );
}

export function parseMoleculeDocuments(
  input: string | Uint8Array,
  formatId: string,
  options: MoleculeDocumentsOptions,
): CodecResult<MoleculeDocumentSet> {
  if (!ACCEPTED_FORMAT_IDS.includes(formatId)) {
    return fail([
      diagnostic(
        "codec.documents.unsupported-format",
        "$",
        `Format ${JSON.stringify(formatId)} is not a molecule document format; accepted formats are ${ACCEPTED_FORMAT_IDS.map((id) => JSON.stringify(id)).join(", ")}`,
      ),
    ]);
  }
  const format = formatId as MoleculeDocumentFormatId;
  if (format === MOLECULE_DOCUMENT_FORMAT_IDS.snapgeneDna) {
    if (typeof input === "string") {
      return fail([
        diagnostic(
          "codec.documents.binary-required",
          "$",
          "SnapGene .dna is a binary format; pass the file bytes as a Uint8Array",
        ),
      ]);
    }
    const parsed = parseSnapGeneDna(input, {
      documentId: options.documentId,
      revision: options.revision,
    });
    if (!parsed.ok) {
      return parsed;
    }
    return succeed(
      {
        formatId: format,
        records: [{ index: 0, document: parsed.value }],
        failures: [],
        diagnostics: parsed.diagnostics,
      },
      parsed.diagnostics,
    );
  }

  let text: string;
  if (typeof input === "string") {
    text = input;
  } else {
    const decoded = decodeText(input, format);
    if (!decoded.ok) {
      return decoded;
    }
    text = decoded.value;
  }
  return collectTextRecords(text, format, options);
}
