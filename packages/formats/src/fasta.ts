/**
 * FASTA reader and writer.
 *
 * FASTA carries no feature table, topology or quality data. The header (ID and
 * optional description) is preserved in `metadata.fasta` so a save re-emits the
 * same header, and the molecule is inferred only from an explicit token in the
 * description. Multi-record files are first-class: `parseFastaDocuments`
 * returns one document per record. `parseFasta` is the single-document entry
 * point and fails with `codec.fasta.multiple-records` rather than truncating.
 */
import {
  DNA_IUPAC_ALPHABET,
  PROTEIN_IUPAC_ALPHABET,
  RNA_IUPAC_ALPHABET,
  parseMoleculeDocument,
  type Diagnostic,
  type JsonObject,
  type MoleculeDocument,
  type MoleculeType,
} from "@slapgene/core";

import { diagnostic, fail, succeed, warning, type CodecResult } from "./diagnostics.js";
import { FORMAT_LIMITS } from "./limits.js";
import { flatFileOmissionDiagnostics } from "./omissions.js";

export interface FastaParseOptions {
  readonly documentId: string;
  readonly revision: number;
  /** Display name override for a single-record file. */
  readonly name?: string;
  /**
   * Explicit molecule context. When supplied, a conflicting header token is a
   * named error. When omitted, the header token wins, falling back to DNA.
   */
  readonly molecule?: MoleculeType;
}

export const FASTA_WRAP_COLUMNS = 60;

const MOLECULE_TOKENS: Readonly<Record<string, MoleculeType>> = Object.freeze({
  dna: "dna",
  rna: "rna",
  protein: "protein",
  aa: "protein",
});

const ALPHABETS: Readonly<Record<MoleculeType, string>> = Object.freeze({
  dna: DNA_IUPAC_ALPHABET,
  rna: RNA_IUPAC_ALPHABET,
  protein: PROTEIN_IUPAC_ALPHABET,
});

interface FastaRecord {
  readonly id: string;
  readonly description: string;
  readonly residues: string;
  readonly hint: MoleculeType | null;
}

function inferMolecule(header: string): MoleculeType | null {
  const match = /(?:^|\s)(DNA|RNA|PROTEIN|AA)(?=\s|$)/iu.exec(header);
  if (match?.[1] === undefined) {
    return null;
  }
  return MOLECULE_TOKENS[match[1].toLowerCase()] ?? null;
}

/**
 * Strip sequence white space, uppercase, and check the requested alphabet.
 * Protein-looking residues in a DNA context are refused with a distinct code
 * so a caller never gets a silently mangled amino-acid record.
 */
function normalizeResidues(
  raw: string,
  molecule: MoleculeType,
  path: string,
  diagnostics: Diagnostic[],
): string | null {
  const compact = raw.replace(/\s+/gu, "");
  const residues = compact.toUpperCase();
  if (residues !== compact) {
    diagnostics.push(
      warning(
        "codec.fasta.normalized-case",
        path,
        "Uppercase conversion applied to match the core IUPAC alphabet",
      ),
    );
  }
  const alphabet = ALPHABETS[molecule];
  const invalid = [...residues].find((residue) => !alphabet.includes(residue));
  if (invalid !== undefined) {
    if (
      molecule === "dna" &&
      [...residues].every((residue) => PROTEIN_IUPAC_ALPHABET.includes(residue)) &&
      [...residues].some((residue) => !DNA_IUPAC_ALPHABET.includes(residue))
    ) {
      diagnostics.push(
        diagnostic(
          "codec.fasta.protein-in-dna",
          path,
          `Residues contain amino-acid letters but the molecule context is DNA; pass molecule: "protein" to read a protein FASTA`,
        ),
      );
      return null;
    }
    diagnostics.push(
      diagnostic(
        "codec.fasta.invalid-residues",
        path,
        `Residue ${JSON.stringify(invalid)} is not in the ${molecule} IUPAC alphabet`,
      ),
    );
    return null;
  }
  return residues;
}

function headerId(line: string): { id: string; description: string } | null {
  const body = line.slice(1);
  const trimmed = body.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const match = /^(\S+)(?:\s+(.*))?$/u.exec(trimmed);
  if (match?.[1] === undefined) {
    return null;
  }
  return { id: match[1], description: match[2] ?? "" };
}

function recordDocumentId(base: string, index: number, total: number): string {
  return total === 1 ? base : `${base}:${String(index + 1)}`;
}

function isFastaHeaderLine(line: string): boolean {
  return line.trim().startsWith(">");
}

/**
 * Split text into one chunk per FASTA record. A record starts at a header line,
 * which the parser also accepts after indentation. Content before the first
 * header becomes its own chunk so the record parser reports it instead of
 * dropping it, mirroring `splitGenbankRecords`; a file with no header yields no
 * chunk. Exported so the molecule-document dispatcher localises a bad record
 * with the same boundaries.
 */
export function splitFastaRecords(text: string): string[] {
  const chunks: string[][] = [];
  let current: string[] | null = null;
  for (const line of text.split(/\r\n|\r|\n/u)) {
    if (isFastaHeaderLine(line)) {
      current = [line];
      chunks.push(current);
      continue;
    }
    if (current === null) {
      if (line.trim().length === 0) {
        continue;
      }
      current = [line];
      chunks.push(current);
      continue;
    }
    current.push(line);
  }
  return chunks.map((chunk) => chunk.join("\n"));
}

function parseFastaChunk(chunk: string, diagnostics: Diagnostic[]): FastaRecord | null {
  let header: { id: string; description: string } | null = null;
  const sequence: string[] = [];
  for (const line of chunk.split(/\r\n|\r|\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed.startsWith(";")) {
      diagnostics.push(
        warning("codec.fasta.comment-skipped", "$", "A FASTA comment line was skipped"),
      );
      continue;
    }
    if (isFastaHeaderLine(line)) {
      header = headerId(trimmed);
      if (header === null) {
        diagnostics.push(
          diagnostic("codec.fasta.missing-id", "$.records", "A FASTA header has no identifier"),
        );
        return null;
      }
      continue;
    }
    if (header === null) {
      diagnostics.push(
        diagnostic(
          "codec.fasta.sequence-before-header",
          "$.records",
          "Sequence data appears before the first FASTA header",
        ),
      );
      continue;
    }
    sequence.push(trimmed);
  }
  if (header === null) {
    return null;
  }
  return {
    id: header.id,
    description: header.description,
    residues: sequence.join(""),
    hint: inferMolecule(header.description),
  };
}

function parseRecords(text: string): {
  records: FastaRecord[];
  diagnostics: Diagnostic[];
} {
  const diagnostics: Diagnostic[] = [];
  const records: FastaRecord[] = [];
  for (const chunk of splitFastaRecords(text)) {
    const record = parseFastaChunk(chunk, diagnostics);
    if (record !== null) {
      records.push(record);
    }
  }
  if (records.length === 0 && !diagnostics.some((entry) => entry.severity === "error")) {
    diagnostics.push(diagnostic("codec.fasta.no-records", "$", "No FASTA record was found"));
  }
  return { records, diagnostics };
}

/** Non-empty string metadata value, or null. */
function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** Header-level refusal when the caller's molecule contradicts the header. */
function moleculeMismatchDiagnostic(
  record: FastaRecord,
  options: FastaParseOptions,
  path: string,
): Diagnostic | null {
  const { molecule } = options;
  if (molecule === undefined || record.hint === null || record.hint === molecule) {
    return null;
  }
  const code =
    molecule === "dna" && record.hint === "protein"
      ? "codec.fasta.protein-in-dna"
      : "codec.fasta.molecule-mismatch";
  return diagnostic(
    code,
    path,
    `Header declares ${record.hint} but the caller requested ${molecule}`,
  );
}

function recordDisplayName(record: FastaRecord, options: FastaParseOptions, total: number): string {
  if (total === 1) {
    return options.name ?? record.id;
  }
  return record.id;
}

function strandednessOf(molecule: MoleculeType): "double" | "single" {
  return molecule === "dna" ? "double" : "single";
}

/** Validate and build one document, or report why the record was skipped. */
function documentForRecord(
  record: FastaRecord,
  index: number,
  total: number,
  options: FastaParseOptions,
  diagnostics: Diagnostic[],
): MoleculeDocument | null {
  const path = `$.records[${String(index)}]`;
  const mismatch = moleculeMismatchDiagnostic(record, options, path);
  if (mismatch !== null) {
    diagnostics.push(mismatch);
    return null;
  }
  const molecule = options.molecule ?? record.hint ?? "dna";
  const residues = normalizeResidues(record.residues, molecule, path, diagnostics);
  if (residues === null) {
    return null;
  }
  if (residues.length > FORMAT_LIMITS.maxResidues) {
    diagnostics.push(
      diagnostic(
        "codec.fasta.residues-too-long",
        path,
        `Sequence has ${String(residues.length)} residues; the limit is ${String(FORMAT_LIMITS.maxResidues)}`,
      ),
    );
    return null;
  }
  const metadata: JsonObject = {
    fasta: {
      id: record.id,
      description: record.description,
      moleculeInferred: record.hint !== null,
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
    residues,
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

export function parseFastaDocuments(
  text: string,
  options: FastaParseOptions,
): CodecResult<readonly MoleculeDocument[]> {
  if (text.length === 0) {
    return fail([diagnostic("codec.fasta.empty-file", "$", "File is empty")]);
  }
  const byteLength = new TextEncoder().encode(text).length;
  if (byteLength > FORMAT_LIMITS.maxFileBytes) {
    return fail([
      diagnostic(
        "codec.fasta.too-large",
        "$",
        `File is ${String(byteLength)} bytes; the limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ]);
  }
  const parsed = parseRecords(text);
  const diagnostics = [...parsed.diagnostics];
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }

  const documents: MoleculeDocument[] = [];
  for (const [index, record] of parsed.records.entries()) {
    const document = documentForRecord(record, index, parsed.records.length, options, diagnostics);
    if (document !== null) {
      documents.push(document);
    }
  }
  if (new Set(documents.map((document) => document.molecule)).size > 1) {
    diagnostics.push(
      diagnostic(
        "codec.fasta.molecule-mixed",
        "$.records",
        "Records resolve to different molecule types; a multi-record file must use one molecule type",
      ),
    );
  }
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }
  if (documents.length === 0) {
    return fail(
      diagnostics.length > 0
        ? diagnostics
        : [diagnostic("codec.fasta.no-records", "$", "No FASTA record was found")],
    );
  }
  return succeed(documents, diagnostics);
}

export function parseFasta(
  text: string,
  options: FastaParseOptions,
): CodecResult<MoleculeDocument> {
  const parsed = parseFastaDocuments(text, options);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.value.length > 1) {
    return fail([
      diagnostic(
        "codec.fasta.multiple-records",
        "$",
        `FASTA file contains ${String(parsed.value.length)} records; a MoleculeDocument holds one molecule. Use parseFastaDocuments for multi-record input`,
      ),
      ...parsed.diagnostics,
    ]);
  }
  const document = parsed.value[0];
  if (document === undefined) {
    return fail([diagnostic("codec.fasta.no-records", "$", "No FASTA record was found")]);
  }
  return succeed(document, parsed.diagnostics);
}

function metadataFasta(document: MoleculeDocument): Record<string, unknown> {
  const value = document.metadata["fasta"];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

/** Keep a stored identifier if it is usable, otherwise derive one from the name. */
function storedFastaId(document: MoleculeDocument, diagnostics: Diagnostic[]): string {
  const storedId = nonEmptyString(metadataFasta(document)["id"]);
  const id = storedId ?? document.name.replace(/\s+/gu, "_");
  if (storedId === null && id !== document.name) {
    diagnostics.push(
      warning(
        "codec.fasta.id-sanitized",
        "$.name",
        `Display name ${JSON.stringify(document.name)} contains white space; the FASTA identifier was written as ${JSON.stringify(id)}`,
      ),
    );
  }
  return id.length === 0 ? "unnamed" : id;
}

/** Replace line breaks so a stored header cannot inject a second record. */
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
      "codec.fasta.header-sanitized",
      "$.metadata.fasta",
      "Line breaks in the stored FASTA header were replaced so they cannot inject records",
    ),
  );
  return {
    id: id.replace(/[\r\n]+/gu, " "),
    description: description.replace(/[\r\n]+/gu, " "),
  };
}

/** Non-DNA documents need a molecule token so a read infers the same molecule. */
function ensureMoleculeToken(
  description: string,
  molecule: MoleculeType,
  diagnostics: Diagnostic[],
): string {
  if (molecule === "dna" || inferMolecule(description) !== null) {
    return description;
  }
  const token = molecule === "rna" ? "RNA" : "PROTEIN";
  diagnostics.push(
    warning(
      "codec.fasta.molecule-token-added",
      "$.metadata.fasta.description",
      `The stored header does not state a molecule; ${token} was appended so a read infers the ${molecule} document`,
    ),
  );
  return description.length > 0 ? `${description} ${token}` : token;
}

function headerFor(
  document: MoleculeDocument,
  molecule: MoleculeType,
  diagnostics: Diagnostic[],
): string {
  const metadata = metadataFasta(document);
  const storedId = storedFastaId(document, diagnostics);
  const sanitized = sanitizeHeaderLines(
    storedId,
    typeof metadata["description"] === "string" ? metadata["description"] : "",
    diagnostics,
  );
  const description = ensureMoleculeToken(sanitized.description, molecule, diagnostics);
  return description.length > 0 ? `${sanitized.id} ${description}` : sanitized.id;
}

export function writeFasta(document: MoleculeDocument): CodecResult<string> {
  const diagnostics: Diagnostic[] = [];
  const validated = parseMoleculeDocument(document);
  if (!validated.ok) {
    return fail(validated.diagnostics);
  }
  const doc = validated.value;
  diagnostics.push(
    ...flatFileOmissionDiagnostics(doc, {
      codePrefix: "codec.fasta",
      metadataKey: "fasta",
      featuresPreserved: false,
    }),
  );
  const header = headerFor(doc, doc.molecule, diagnostics);
  const lines: string[] = [`>${header}`];
  for (let offset = 0; offset < doc.residues.length; offset += FASTA_WRAP_COLUMNS) {
    lines.push(doc.residues.slice(offset, offset + FASTA_WRAP_COLUMNS));
  }
  return succeed(`${lines.join("\n")}\n`, diagnostics);
}

export function writeFastaDocuments(documents: readonly MoleculeDocument[]): CodecResult<string> {
  if (documents.length === 0) {
    return fail([diagnostic("codec.fasta.no-records", "$", "No document was supplied to write")]);
  }
  const diagnostics: Diagnostic[] = [];
  const chunks: string[] = [];
  for (const [index, document] of documents.entries()) {
    const written = writeFasta(document);
    if (!written.ok) {
      return fail([
        diagnostic(
          "codec.fasta.record-write-failed",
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
