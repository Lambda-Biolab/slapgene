/**
 * FASTQ reader and writer.
 *
 * FASTQ has no core quality field, so the ASCII quality string and the Phred
 * offset are carried in `metadata.fastq` and re-emitted on save. Sequence and
 * quality lines may be wrapped; the record ends when the quality length equals
 * the normalized residue length. A short or long quality block, a record that
 * ends early, and a quality character outside the declared offset are typed
 * rejections. Phred+33 is the default and the offset is never guessed.
 */
import {
  DNA_IUPAC_ALPHABET,
  RNA_IUPAC_ALPHABET,
  parseMoleculeDocument,
  type Diagnostic,
  type JsonObject,
  type MoleculeDocument,
} from "@slapgene/core";

import { diagnostic, fail, succeed, warning, type CodecResult } from "./diagnostics.js";
import { FORMAT_LIMITS } from "./limits.js";
import { flatFileOmissionDiagnostics } from "./omissions.js";

export type FastqPhredOffset = 33 | 64;

export interface FastqParseOptions {
  readonly documentId: string;
  readonly revision: number;
  readonly name?: string;
  /** Sequence alphabet context; FASTQ qualities are DNA/RNA only. */
  readonly molecule?: "dna" | "rna";
  /** ASCII offset for the quality characters. Defaults to 33 (Sanger). */
  readonly phredOffset?: FastqPhredOffset;
}

interface FastqRecord {
  readonly id: string;
  readonly description: string;
  readonly plus: string;
  readonly residues: string;
  readonly quality: string;
}

const ALPHABETS: Readonly<Record<"dna" | "rna", string>> = Object.freeze({
  dna: DNA_IUPAC_ALPHABET,
  rna: RNA_IUPAC_ALPHABET,
});

function headerId(line: string): { id: string; description: string } | null {
  const trimmed = line.slice(1).trim();
  if (trimmed.length === 0) {
    return null;
  }
  const match = /^(\S+)(?:\s+(.*))?$/u.exec(trimmed);
  if (match?.[1] === undefined) {
    return null;
  }
  return { id: match[1], description: match[2] ?? "" };
}

function validateQuality(
  quality: string,
  offset: FastqPhredOffset,
  path: string,
  diagnostics: Diagnostic[],
): void {
  for (let index = 0; index < quality.length; index += 1) {
    const code = quality.charCodeAt(index);
    if (code < offset || code > 126) {
      diagnostics.push(
        diagnostic(
          "codec.fastq.quality-out-of-range",
          `${path}.quality[${String(index)}]`,
          `Quality character ${JSON.stringify(quality.charAt(index))} (code ${String(code)}) is outside the Phred+${String(offset)} range ${String(offset)}..126`,
        ),
      );
      return;
    }
  }
}

interface FastaHeaderLike {
  readonly id: string;
  readonly description: string;
}

/** Read one header line, skipping blank lines and stopping on a bad header. */
function scanHeader(
  lines: readonly string[],
  index: number,
  recordIndex: number,
  diagnostics: Diagnostic[],
): { readonly header: FastaHeaderLike; readonly next: number } | { readonly skip: number } | null {
  const headerLine = lines[index] ?? "";
  if (headerLine.length === 0) {
    return { skip: 1 };
  }
  if (!headerLine.startsWith("@")) {
    diagnostics.push(
      diagnostic(
        "codec.fastq.malformed-record",
        `$.records[${String(recordIndex)}]`,
        "A FASTQ record must start with '@'",
      ),
    );
    return null;
  }
  const header = headerId(headerLine);
  if (header === null) {
    diagnostics.push(
      diagnostic(
        "codec.fastq.missing-id",
        `$.records[${String(recordIndex)}]`,
        "A FASTQ header has no identifier",
      ),
    );
    return null;
  }
  return { header, next: 1 };
}

interface SequenceScan {
  readonly residues: string;
  readonly plus: string;
  readonly next: number;
}

/** Read sequence lines up to the `+` separator. */
function scanSequence(
  lines: readonly string[],
  index: number,
  recordIndex: number,
  diagnostics: Diagnostic[],
): SequenceScan | null {
  const sequenceLines: string[] = [];
  while (index < lines.length && !(lines[index] ?? "").startsWith("+")) {
    sequenceLines.push(lines[index] ?? "");
    index += 1;
  }
  if (index >= lines.length) {
    diagnostics.push(
      diagnostic(
        "codec.fastq.truncated",
        `$.records[${String(recordIndex)}]`,
        "Record ends before its '+' separator and quality block",
      ),
    );
    return null;
  }
  const plus = (lines[index] ?? "").slice(1);
  const sequence = sequenceLines.join("").replace(/\s+/gu, "");
  const residues = sequence.toUpperCase();
  if (residues !== sequence) {
    diagnostics.push(
      warning(
        "codec.fastq.normalized-case",
        `$.records[${String(recordIndex)}].residues`,
        "Uppercase conversion applied to match the core IUPAC alphabet",
      ),
    );
  }
  return { residues, plus, next: index + 1 };
}

/** The length refusal for a quality block, or null when it matches. */
function qualityLengthDiagnostic(
  qualityLength: number,
  residueCount: number,
  recordIndex: number,
): Diagnostic | null {
  if (qualityLength === residueCount) {
    return null;
  }
  const path = `$.records[${String(recordIndex)}]`;
  const message = `Quality block has ${String(qualityLength)} characters for ${String(residueCount)} residues`;
  return qualityLength < residueCount
    ? diagnostic("codec.fastq.truncated", path, message)
    : diagnostic("codec.fastq.quality-length-mismatch", `${path}.quality`, message);
}

/** Read quality lines until they cover the residues. */
function scanQuality(
  lines: readonly string[],
  index: number,
  recordIndex: number,
  residueCount: number,
  diagnostics: Diagnostic[],
): { readonly quality: string; readonly next: number } | null {
  const qualityLines: string[] = [];
  let qualityLength = 0;
  while (qualityLength < residueCount && index < lines.length) {
    const line = lines[index] ?? "";
    if (line.length === 0) {
      diagnostics.push(
        diagnostic(
          "codec.fastq.truncated",
          `$.records[${String(recordIndex)}]`,
          "Record ends before its quality block is complete",
        ),
      );
      return null;
    }
    qualityLines.push(line);
    qualityLength += line.length;
    index += 1;
  }
  const lengthIssue = qualityLengthDiagnostic(qualityLength, residueCount, recordIndex);
  if (lengthIssue !== null) {
    diagnostics.push(lengthIssue);
    return null;
  }
  return { quality: qualityLines.join(""), next: index };
}

function parseRecords(
  text: string,
  offset: FastqPhredOffset,
): {
  records: FastqRecord[];
  diagnostics: Diagnostic[];
} {
  const diagnostics: Diagnostic[] = [];
  const lines = text.split(/\r\n|\r|\n/u);
  const records: FastqRecord[] = [];
  let index = 0;

  while (index < lines.length) {
    const header = scanHeader(lines, index, records.length, diagnostics);
    if (header === null) break;
    if ("skip" in header) {
      index += header.skip;
      continue;
    }
    index += header.next;

    const sequence = scanSequence(lines, index, records.length, diagnostics);
    if (sequence === null) break;
    index = sequence.next;

    const quality = scanQuality(
      lines,
      index,
      records.length,
      sequence.residues.length,
      diagnostics,
    );
    if (quality === null) break;
    index = quality.next;

    validateQuality(quality.quality, offset, `$.records[${String(records.length)}]`, diagnostics);
    if (diagnostics.some((entry) => entry.severity === "error")) {
      break;
    }
    records.push({
      id: header.header.id,
      description: header.header.description,
      plus: sequence.plus,
      residues: sequence.residues,
      quality: quality.quality,
    });
  }

  if (records.length === 0 && diagnostics.length === 0) {
    diagnostics.push(diagnostic("codec.fastq.no-records", "$", "No FASTQ record was found"));
  }
  return { records, diagnostics };
}

function recordDocumentId(base: string, index: number, total: number): string {
  return total === 1 ? base : `${base}:${String(index + 1)}`;
}

function invalidResidueDiagnostics(
  records: readonly FastqRecord[],
  alphabet: string,
  molecule: "dna" | "rna",
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const [index, record] of records.entries()) {
    const invalid = [...record.residues].find((residue) => !alphabet.includes(residue));
    if (invalid !== undefined) {
      diagnostics.push(
        diagnostic(
          "codec.fastq.invalid-residues",
          `$.records[${String(index)}].residues`,
          `Residue ${JSON.stringify(invalid)} is not in the ${molecule} IUPAC alphabet`,
        ),
      );
    }
  }
  return diagnostics;
}

function strandednessOf(molecule: "dna" | "rna"): "double" | "single" {
  return molecule === "dna" ? "double" : "single";
}

function recordDisplayName(record: FastqRecord, options: FastqParseOptions, total: number): string {
  return total === 1 ? (options.name ?? record.id) : record.id;
}

function documentForRecord(
  record: FastqRecord,
  index: number,
  total: number,
  molecule: "dna" | "rna",
  offset: FastqPhredOffset,
  options: FastqParseOptions,
  diagnostics: Diagnostic[],
): MoleculeDocument | null {
  if (record.residues.length > FORMAT_LIMITS.maxResidues) {
    diagnostics.push(
      diagnostic(
        "codec.fastq.residues-too-long",
        `$.records[${String(index)}]`,
        `Sequence has ${String(record.residues.length)} residues; the limit is ${String(FORMAT_LIMITS.maxResidues)}`,
      ),
    );
    return null;
  }
  const metadata: JsonObject = {
    fastq: {
      id: record.id,
      description: record.description,
      plus: record.plus,
      quality: record.quality,
      phredOffset: offset,
    },
  };
  const document = {
    schemaVersion: 1,
    documentId: recordDocumentId(options.documentId, index, total),
    revision: options.revision,
    name: recordDisplayName(record, options, total),
    molecule,
    topology: "linear" as const,
    strandedness: strandednessOf(molecule),
    residues: record.residues,
    features: [],
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata,
    provenance: [],
  };
  const validated = parseMoleculeDocument(document);
  if (!validated.ok) {
    diagnostics.push(...validated.diagnostics);
    return null;
  }
  return validated.value;
}

/** The requested Phred offset, or null when it is not one of the two supported. */
function resolvePhredOffset(options: FastqParseOptions): FastqPhredOffset | null {
  const offset = options.phredOffset ?? 33;
  return offset === 33 || offset === 64 ? offset : null;
}

export function parseFastqDocuments(
  text: string,
  options: FastqParseOptions,
): CodecResult<readonly MoleculeDocument[]> {
  if (text.length === 0) {
    return fail([diagnostic("codec.fastq.empty-file", "$", "File is empty")]);
  }
  const byteLength = new TextEncoder().encode(text).length;
  if (byteLength > FORMAT_LIMITS.maxFileBytes) {
    return fail([
      diagnostic(
        "codec.fastq.too-large",
        "$",
        `File is ${String(byteLength)} bytes; the limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ]);
  }
  const offset = resolvePhredOffset(options);
  if (offset === null) {
    return fail([
      diagnostic(
        "codec.fastq.phred-offset-invalid",
        "$.phredOffset",
        `Phred offset ${String(options.phredOffset)} is not supported; use 33 (Sanger) or 64 (old Illumina)`,
      ),
    ]);
  }
  const molecule = options.molecule ?? "dna";
  const parsed = parseRecords(text, offset);
  const diagnostics = [
    ...parsed.diagnostics,
    ...invalidResidueDiagnostics(parsed.records, ALPHABETS[molecule], molecule),
  ];
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }

  const documents: MoleculeDocument[] = [];
  const total = parsed.records.length;
  for (const [index, record] of parsed.records.entries()) {
    const document = documentForRecord(
      record,
      index,
      total,
      molecule,
      offset,
      options,
      diagnostics,
    );
    if (document !== null) {
      documents.push(document);
    }
  }
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }
  return succeed(documents, diagnostics);
}

export function parseFastq(
  text: string,
  options: FastqParseOptions,
): CodecResult<MoleculeDocument> {
  const parsed = parseFastqDocuments(text, options);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.value.length > 1) {
    return fail([
      diagnostic(
        "codec.fastq.multiple-records",
        "$",
        `FASTQ file contains ${String(parsed.value.length)} records; a MoleculeDocument holds one molecule. Use parseFastqDocuments for multi-record input`,
      ),
      ...parsed.diagnostics,
    ]);
  }
  const document = parsed.value[0];
  if (document === undefined) {
    return fail([diagnostic("codec.fastq.no-records", "$", "No FASTQ record was found")]);
  }
  return succeed(document, parsed.diagnostics);
}

function metadataFastq(document: MoleculeDocument): Record<string, unknown> {
  const value = document.metadata["fastq"];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

/** Non-empty string metadata value, or null. */
function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function sanitizeId(
  document: MoleculeDocument,
  storedId: string | null,
  diagnostics: Diagnostic[],
): string {
  const id = storedId ?? document.name.replace(/\s+/gu, "_");
  if (storedId === null && id !== document.name) {
    diagnostics.push(
      warning(
        "codec.fastq.id-sanitized",
        "$.name",
        `Display name ${JSON.stringify(document.name)} contains white space; the FASTQ identifier was written as ${JSON.stringify(id)}`,
      ),
    );
  }
  return id.length === 0 ? "unnamed" : id;
}

function sanitizeHeaderLines(
  id: string,
  description: string,
  diagnostics: Diagnostic[],
): { readonly id: string; readonly description: string } {
  if (!/[\r\n]/u.test(id) && !/[\r\n]/u.test(description)) {
    return { id, description };
  }
  diagnostics.push(
    warning(
      "codec.fastq.header-sanitized",
      "$.metadata.fastq",
      "Line breaks in the stored FASTQ header were replaced so they cannot inject records",
    ),
  );
  return {
    id: id.replace(/[\r\n]+/gu, " "),
    description: description.replace(/[\r\n]+/gu, " "),
  };
}

function headerFor(document: MoleculeDocument, diagnostics: Diagnostic[]): string {
  const metadata = metadataFastq(document);
  const id = sanitizeId(document, nonEmptyString(metadata["id"]), diagnostics);
  const sanitized = sanitizeHeaderLines(
    id,
    typeof metadata["description"] === "string" ? metadata["description"] : "",
    diagnostics,
  );
  return sanitized.description.length > 0
    ? `${sanitized.id} ${sanitized.description}`
    : sanitized.id;
}

/** The quality-block refusal, or null when the stored quality can be written. */
function qualityFailure(
  document: MoleculeDocument,
  metadata: Record<string, unknown>,
): CodecResult<string> | null {
  const quality = typeof metadata["quality"] === "string" ? metadata["quality"] : null;
  if (quality === null) {
    return fail([
      diagnostic(
        "codec.fastq.quality-missing",
        "$.metadata.fastq.quality",
        "The document has no stored FASTQ quality string; a quality block is never fabricated",
      ),
    ]);
  }
  if (quality.length !== document.residues.length) {
    return fail([
      diagnostic(
        "codec.fastq.quality-length-mismatch",
        "$.metadata.fastq.quality",
        `Quality string has ${String(quality.length)} characters for ${String(document.residues.length)} residues`,
      ),
    ]);
  }
  return null;
}

/** The stored Phred offset, or the refusal for an unsupported value. */
function storedPhredOffset(
  metadata: Record<string, unknown>,
): FastqPhredOffset | CodecResult<string> {
  const rawOffset = metadata["phredOffset"];
  if (rawOffset === 33 || rawOffset === 64) {
    return rawOffset;
  }
  return fail([
    diagnostic(
      "codec.fastq.phred-offset-invalid",
      "$.metadata.fastq.phredOffset",
      "Stored Phred offset must be 33 or 64",
    ),
  ]);
}

export function writeFastq(document: MoleculeDocument): CodecResult<string> {
  const diagnostics: Diagnostic[] = [];
  const validated = parseMoleculeDocument(document);
  if (!validated.ok) {
    return fail(validated.diagnostics);
  }
  const doc = validated.value;
  if (doc.molecule === "protein") {
    return fail([
      diagnostic(
        "codec.fastq.molecule-unsupported",
        "$.molecule",
        "Protein FASTQ is out of scope; the codec reads DNA and RNA records",
      ),
    ]);
  }
  const metadata = metadataFastq(doc);
  diagnostics.push(
    ...flatFileOmissionDiagnostics(doc, {
      codePrefix: "codec.fastq",
      metadataKey: "fastq",
      featuresPreserved: false,
    }),
  );
  const qualityIssue = qualityFailure(doc, metadata);
  if (qualityIssue !== null) {
    return qualityIssue;
  }
  const offset = storedPhredOffset(metadata);
  if (typeof offset !== "number") {
    return offset;
  }
  const quality = metadata["quality"] as string;
  validateQuality(quality, offset, "$.metadata.fastq", diagnostics);
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }
  const rawPlus = typeof metadata["plus"] === "string" ? metadata["plus"] : "";
  const plus = rawPlus.replace(/[\r\n]+/gu, " ");
  if (plus !== rawPlus) {
    diagnostics.push(
      warning(
        "codec.fastq.header-sanitized",
        "$.metadata.fastq.plus",
        "Line breaks in the stored plus-line text were replaced",
      ),
    );
  }
  const header = headerFor(doc, diagnostics);
  return succeed(`@${header}\n${doc.residues}\n+${plus}\n${quality}\n`, diagnostics);
}

export function writeFastqDocuments(documents: readonly MoleculeDocument[]): CodecResult<string> {
  if (documents.length === 0) {
    return fail([diagnostic("codec.fastq.no-records", "$", "No document was supplied to write")]);
  }
  const diagnostics: Diagnostic[] = [];
  const chunks: string[] = [];
  for (const [index, document] of documents.entries()) {
    const written = writeFastq(document);
    if (!written.ok) {
      return fail([
        diagnostic(
          "codec.fastq.record-write-failed",
          `$[${String(index)}]`,
          "A record could not be written",
        ),
        ...written.diagnostics,
      ]);
    }
    diagnostics.push(...written.diagnostics);
    chunks.push(written.value);
  }
  return succeed(chunks.join(""), diagnostics);
}
