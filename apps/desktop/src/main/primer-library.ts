/**
 * Persistent primer database (documented SnapGene 9 behaviour).
 *
 * One versioned JSON file in the application user-data directory holds the
 * curated primers. The file is untrusted input on every read: a missing file is
 * an empty library, but a present file that fails validation is a named
 * refusal, never an empty library that would silently lose the user's data. A
 * refused library also refuses every mutation, so a corrupt file is never
 * overwritten.
 *
 * Writes go through the formats durable-write contract supplied by the Node
 * port (sibling temporary file, fsync, atomic rename, directory fsync). The
 * service itself is Electron-free and filesystem-agnostic; tests inject ports.
 *
 * Paths never cross IPC: listing returns entries only, CSV import/export pick
 * their path inside the main process and export returns a base name.
 */
import {
  DNA_IUPAC_ALPHABET,
  primerSchema,
  timestampSchema,
  type Diagnostic,
  type Primer,
  type Timestamp,
} from "@slapgene/core";
import { diagnostic } from "@slapgene/formats";

import {
  documentRefusal,
  type DocumentRefusal,
  type PrimerLibraryEntry,
  type PrimerLibraryExportResponse,
  type PrimerLibraryIdPayload,
  type PrimerLibraryImportPayload,
  type PrimerLibraryImportResponse,
  type PrimerLibraryInput,
  type PrimerLibraryListResponse,
  type PrimerLibraryMutationResponse,
  type PrimerLibraryUpdatePayload,
} from "../shared/ipc";

export const PRIMER_LIBRARY_FILE_VERSION = 1 as const;

export const PRIMER_LIBRARY_LIMITS = Object.freeze({
  maxEntries: 5_000,
  maxFileBytes: 8 * 1024 * 1024,
  maxCsvBytes: 8 * 1024 * 1024,
  maxNameLength: 1_024,
  maxSequenceLength: 10_000,
  maxNotesLength: 100_000,
});

const ENTRY_KEYS = ["primerId", "name", "sequence", "notes", "createdAt", "updatedAt"] as const;

const LIBRARY_ENVELOPE_KEYS = ["schemaVersion", "entries"] as const;

const CSV_HEADER = ["Name", "Sequence", "Notes", "Added"] as const;
const CSV_HEADER_LINE = CSV_HEADER.join(",");

export interface PrimerLibraryFilePort {
  /** Raw file text, or null when the file does not exist. */
  readLibrary(): string | null;
  /** Atomic replacement through the formats durable-write contract. */
  writeLibrary(bytes: Uint8Array): void;
  sizeOf(path: string): number | null;
  readText(path: string): string;
  writeText(path: string, text: string): void;
}

export interface PrimerLibraryDocumentPort {
  /** Only presence is read; a new document has no saved path yet. */
  info(documentId: string): { readonly path: string | null } | null;
}

export interface PrimerLibraryDialogPort {
  pickCsvOpenPath(): Promise<string | null>;
  pickCsvSavePath(suggestedName: string): Promise<string | null>;
}

export interface PrimerLibraryPorts {
  readonly files: PrimerLibraryFilePort;
  readonly documents: PrimerLibraryDocumentPort;
  readonly dialogs: PrimerLibraryDialogPort;
  readonly ids: { primerId(): string };
  readonly clock: { now(): Timestamp };
}

export interface PrimerLibrary {
  list(): PrimerLibraryListResponse;
  add(payload: PrimerLibraryInput): PrimerLibraryMutationResponse;
  update(payload: PrimerLibraryUpdatePayload): PrimerLibraryMutationResponse;
  remove(payload: PrimerLibraryIdPayload): PrimerLibraryMutationResponse;
  importFromDocument(payload: PrimerLibraryImportPayload): PrimerLibraryImportResponse;
  importCsv(): Promise<PrimerLibraryImportResponse>;
  exportCsv(): Promise<PrimerLibraryExportResponse>;
}

export type PrimerLibraryParseResult =
  | { readonly ok: true; readonly entries: readonly PrimerLibraryEntry[] }
  | { readonly ok: false; readonly message: string; readonly diagnostics: readonly Diagnostic[] };

type InputResult =
  | {
      readonly ok: true;
      readonly value: { readonly name: string; readonly sequence: string; readonly notes: string };
    }
  | {
      readonly ok: false;
      readonly code: "invalid-payload" | "invalid-primer-sequence";
      readonly message: string;
      readonly diagnostics: readonly Diagnostic[];
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type InputFailure = Extract<InputResult, { readonly ok: false }>;
type FileParseFailure = Extract<PrimerLibraryParseResult, { readonly ok: false }>;

/** An `invalid-payload` refusal: the shape the renderer sent is wrong. */
function payloadFailure(message: string): InputFailure {
  return { ok: false, code: "invalid-payload", message, diagnostics: [] };
}

function sequenceFailure(message: string, path: string, detail: string): InputFailure {
  return {
    ok: false,
    code: "invalid-primer-sequence",
    message,
    diagnostics: [invalidSequenceDiagnostic(path, detail)],
  };
}

/** A named refusal for a library file that cannot be loaded. */
function fileRefusal(
  code: string,
  path: string,
  detail: string,
  message: string,
): FileParseFailure {
  return { ok: false, message, diagnostics: [diagnostic(code, path, detail)] };
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return (
    own.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function isToken(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !/\s/u.test(value);
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && timestampSchema.safeParse(value).success;
}

function invalidSequenceDiagnostic(path: string, message: string): Diagnostic {
  return diagnostic("primer-library.invalid-sequence", path, message);
}

/** Name and notes: bounded, trimmed, and free of NUL. */
function checkPrimerName(name: string, notes: string): { readonly ok: true } | InputFailure {
  if (name.length === 0 || name.length > PRIMER_LIBRARY_LIMITS.maxNameLength) {
    return payloadFailure(
      `Primer name must be 1-${String(PRIMER_LIBRARY_LIMITS.maxNameLength)} characters`,
    );
  }
  if (name.includes("\u0000") || notes.includes("\u0000")) {
    return payloadFailure("Primer text must not contain NUL characters");
  }
  if (notes.length > PRIMER_LIBRARY_LIMITS.maxNotesLength) {
    return payloadFailure(
      `Primer notes must be at most ${String(PRIMER_LIBRARY_LIMITS.maxNotesLength)} characters`,
    );
  }
  return { ok: true };
}

/** The first residue that is not uppercase IUPAC DNA, or -1. */
function firstInvalidResidue(sequence: string): number {
  for (let index = 0; index < sequence.length; index += 1) {
    if (!DNA_IUPAC_ALPHABET.includes(sequence.charAt(index))) return index;
  }
  return -1;
}

/** Sequence: non-empty, bounded, and uppercase IUPAC DNA only. */
function checkPrimerSequence(sequence: string): { readonly ok: true } | InputFailure {
  if (sequence.length === 0) {
    return sequenceFailure(
      "Primer sequence must not be empty",
      "$.sequence",
      "Sequence must not be empty",
    );
  }
  if (sequence.length > PRIMER_LIBRARY_LIMITS.maxSequenceLength) {
    const limit = String(PRIMER_LIBRARY_LIMITS.maxSequenceLength);
    return sequenceFailure(
      `Primer sequence must be at most ${limit} residues`,
      "$.sequence",
      `Sequence must be at most ${limit} residues`,
    );
  }
  const invalidIndex = firstInvalidResidue(sequence);
  if (invalidIndex >= 0) {
    const residue = sequence.charAt(invalidIndex);
    return sequenceFailure(
      `Residue ${JSON.stringify(residue)} at index ${String(invalidIndex)} is not uppercase IUPAC DNA`,
      `$.sequence[${String(invalidIndex)}]`,
      `Residue ${JSON.stringify(residue)} is not uppercase IUPAC DNA (${DNA_IUPAC_ALPHABET})`,
    );
  }
  return { ok: true };
}

/**
 * Validate an untrusted name/sequence/notes triple. The sequence must be
 * non-empty uppercase IUPAC DNA, matching the core document's primer rule; a
 * lowercase or ambiguity-invalid sequence is refused by name, never coerced.
 */
export function validatePrimerInput(input: unknown): InputResult {
  if (!isRecord(input)) {
    return payloadFailure("A primer must be an object with name, sequence and notes");
  }
  if (!hasExactKeys(input, ["name", "sequence", "notes"])) {
    return payloadFailure("A primer must contain exactly name, sequence and notes");
  }
  const rawName = input["name"];
  const rawSequence = input["sequence"];
  const rawNotes = input["notes"];
  if (typeof rawName !== "string") return payloadFailure("Primer name must be text");
  if (typeof rawNotes !== "string") return payloadFailure("Primer notes must be text");
  const name = rawName.trim();
  const nameCheck = checkPrimerName(name, rawNotes);
  if (!nameCheck.ok) return nameCheck;
  if (typeof rawSequence !== "string") {
    return sequenceFailure("Primer sequence must be text", "$.sequence", "Sequence must be text");
  }
  const sequence = rawSequence.trim();
  const sequenceCheck = checkPrimerSequence(sequence);
  if (!sequenceCheck.ok) return sequenceCheck;
  return { ok: true, value: { name, sequence, notes: rawNotes } };
}

function validateLibraryEntry(value: unknown): PrimerLibraryEntry | null {
  if (!isRecord(value) || !hasExactKeys(value, ENTRY_KEYS)) return null;
  const primerId = value["primerId"];
  const name = value["name"];
  const sequence = value["sequence"];
  const notes = value["notes"];
  const createdAt = value["createdAt"];
  const updatedAt = value["updatedAt"];
  if (!isToken(primerId) || !isTimestamp(createdAt) || !isTimestamp(updatedAt)) return null;
  const input = validatePrimerInput({ name, sequence, notes });
  if (!input.ok) return null;
  // The core schema is the single primer contract; re-parse so a library entry
  // can never hold a field shape the document contract would reject.
  const parsed = primerSchema.safeParse({
    id: primerId,
    name: input.value.name,
    sequence: input.value.sequence,
    notes: input.value.notes,
    color: null,
    phosphorylated5Prime: false,
    dateAdded: createdAt,
    metadata: {},
  });
  if (!parsed.success) return null;
  return {
    primerId,
    name: input.value.name,
    sequence: input.value.sequence,
    notes: input.value.notes,
    createdAt,
    updatedAt,
  };
}

/**
 * Parse the library file. `null` (no file yet) is an empty library; every other
 * malformed or out-of-policy input is a refusal. Duplicate ids or names make
 * the file ambiguous and therefore corrupt.
 */
export function parsePrimerLibraryFile(text: string | null): PrimerLibraryParseResult {
  if (text === null) return { ok: true, entries: [] };
  if (text.length > PRIMER_LIBRARY_LIMITS.maxFileBytes) {
    return fileRefusal(
      "primer-library.file-too-large",
      "$",
      `Library file must be at most ${String(PRIMER_LIBRARY_LIMITS.maxFileBytes)} bytes`,
      "The primer library file exceeds the supported size",
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch {
    return fileRefusal(
      "primer-library.invalid-json",
      "$",
      "Library file is not valid JSON",
      "The primer library file is not valid JSON",
    );
  }
  if (!isRecord(raw) || !hasExactKeys(raw, LIBRARY_ENVELOPE_KEYS)) {
    return fileRefusal(
      "primer-library.invalid-envelope",
      "$",
      "Library file must contain exactly schemaVersion and entries",
      "The primer library file has an unexpected shape",
    );
  }
  if (raw["schemaVersion"] !== PRIMER_LIBRARY_FILE_VERSION) {
    return fileRefusal(
      "primer-library.unsupported-version",
      "$.schemaVersion",
      `Expected schema version ${String(PRIMER_LIBRARY_FILE_VERSION)}`,
      "The primer library file has an unsupported schema version",
    );
  }
  const candidates = raw["entries"];
  if (!Array.isArray(candidates)) {
    return fileRefusal(
      "primer-library.invalid-entries",
      "$.entries",
      "Entries must be an array",
      "The primer library entries must be an array",
    );
  }
  if (candidates.length > PRIMER_LIBRARY_LIMITS.maxEntries) {
    return fileRefusal(
      "primer-library.too-many-entries",
      "$.entries",
      `Library must contain at most ${String(PRIMER_LIBRARY_LIMITS.maxEntries)} entries`,
      `The primer library exceeds ${String(PRIMER_LIBRARY_LIMITS.maxEntries)} entries`,
    );
  }
  return collectLibraryEntries(candidates);
}

/** Validate every entry, refusing the first invalid one or the first duplicate. */
function collectLibraryEntries(
  candidates: readonly unknown[],
): { readonly ok: true; readonly entries: readonly PrimerLibraryEntry[] } | FileParseFailure {
  const entries: PrimerLibraryEntry[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (let index = 0; index < candidates.length; index += 1) {
    const path = `$.entries[${String(index)}]`;
    const entry = validateLibraryEntry(candidates[index]);
    if (entry === null) {
      return fileRefusal(
        "primer-library.invalid-entry",
        path,
        "Entry must hold a unique token id, a bounded name, an uppercase IUPAC DNA sequence, bounded notes and UTC timestamps",
        `Primer library entry ${String(index + 1)} is invalid`,
      );
    }
    const nameKey = entry.name.toLowerCase();
    if (ids.has(entry.primerId) || names.has(nameKey)) {
      return fileRefusal(
        "primer-library.duplicate-entry",
        path,
        "Entry ids and names must be unique in the library",
        `Primer library entry ${String(index + 1)} duplicates an id or name`,
      );
    }
    ids.add(entry.primerId);
    names.add(nameKey);
    entries.push(entry);
  }
  return { ok: true, entries };
}

export function serializePrimerLibraryFile(entries: readonly PrimerLibraryEntry[]): string {
  return `${JSON.stringify(
    {
      schemaVersion: PRIMER_LIBRARY_FILE_VERSION,
      entries: entries.map((entry) => ({
        primerId: entry.primerId,
        name: entry.name,
        sequence: entry.sequence,
        notes: entry.notes,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      })),
    },
    null,
    2,
  )}\n`;
}

const SPREADSHEET_FORMULA_PREFIXES = ["=", "+", "-", "@"] as const;
const SPREADSHEET_ESCAPE = "'";

/**
 * Spreadsheet applications evaluate a cell whose first character is `=`, `+`,
 * `-` or `@`. A primer name or note is user data, so an exported value that
 * starts with one of those characters is prefixed with an apostrophe. A
 * leading apostrophe is itself doubled so `export -> import` stays lossless.
 */
function escapeSpreadsheetField(value: string): string {
  const first = value.charAt(0);
  if (
    first === SPREADSHEET_ESCAPE ||
    SPREADSHEET_FORMULA_PREFIXES.some((prefix) => first === prefix)
  ) {
    return `${SPREADSHEET_ESCAPE}${value}`;
  }
  return value;
}

/** Reverse `escapeSpreadsheetField` for SlapGene's exported convention. */
function unescapeSpreadsheetField(value: string): string {
  if (!value.startsWith(SPREADSHEET_ESCAPE)) return value;
  const second = value.charAt(1);
  if (
    second === SPREADSHEET_ESCAPE ||
    SPREADSHEET_FORMULA_PREFIXES.some((prefix) => second === prefix)
  ) {
    return value.slice(1);
  }
  return value;
}

function csvField(value: string): string {
  const escaped = escapeSpreadsheetField(value);
  if (!/[",\r\n]/u.test(escaped)) return escaped;
  return `"${escaped.replaceAll('"', '""')}"`;
}

/**
 * Deterministic CSV export: one documented text format for primer data
 * (RFC 4180 quoting, LF row endings, trailing newline). The header names the
 * four stored fields, so export -> import is lossless.
 */
export function serializePrimerCsv(entries: readonly PrimerLibraryEntry[]): string {
  const lines = [CSV_HEADER_LINE];
  for (const entry of entries) {
    lines.push(
      [csvField(entry.name), csvField(entry.sequence), csvField(entry.notes), entry.createdAt].join(
        ",",
      ),
    );
  }
  return `${lines.join("\n")}\n`;
}

export type CsvRow = {
  readonly name: string;
  readonly sequence: string;
  readonly notes: string;
  readonly createdAt: Timestamp | null;
};

export type CsvParseResult =
  | { readonly ok: true; readonly rows: readonly CsvRow[] }
  | { readonly ok: false; readonly message: string; readonly diagnostics: readonly Diagnostic[] };

type CsvFailure = Extract<CsvParseResult, { readonly ok: false }>;

function csvRefusal(code: string, path: string, detail: string, message: string): CsvFailure {
  return { ok: false, message, diagnostics: [diagnostic(code, path, detail)] };
}

interface CsvScanState {
  rows: string[][];
  row: string[];
  field: string;
  quoted: boolean;
}

/** Finish the current field and row. */
function endCsvRow(state: CsvScanState): void {
  state.row.push(state.field);
  state.rows.push(state.row);
  state.row = [];
  state.field = "";
}

/** One character inside a quoted field; `""` is a literal quote. */
function consumeQuotedCharacter(text: string, index: number, state: CsvScanState): number {
  const character = text.charAt(index);
  if (character !== '"') {
    state.field += character;
    return index + 1;
  }
  if (text.charAt(index + 1) === '"') {
    state.field += '"';
    return index + 2;
  }
  state.quoted = false;
  return index + 1;
}

/** A row break, or a plain character appended to the field. */
function consumeLineBreak(text: string, index: number, state: CsvScanState): number {
  const character = text.charAt(index);
  if (character === "\r" && text.charAt(index + 1) === "\n") {
    endCsvRow(state);
    return index + 2;
  }
  if (character === "\n" || character === "\r") {
    endCsvRow(state);
    return index + 1;
  }
  state.field += character;
  return index + 1;
}

/** One character outside a quoted field: a quote opens, a comma or newline splits. */
function consumePlainCharacter(text: string, index: number, state: CsvScanState): number {
  const character = text.charAt(index);
  if (character === '"' && state.field.length === 0) {
    state.quoted = true;
    return index + 1;
  }
  if (character === ",") {
    state.row.push(state.field);
    state.field = "";
    return index + 1;
  }
  return consumeLineBreak(text, index, state);
}

/** RFC 4180 records, or null when the input ends inside a quoted field. */
function parseCsvRecords(text: string): string[][] | null {
  const state: CsvScanState = { rows: [], row: [], field: "", quoted: false };
  let index = 0;
  while (index < text.length) {
    index = state.quoted
      ? consumeQuotedCharacter(text, index, state)
      : consumePlainCharacter(text, index, state);
  }
  if (state.quoted) return null;
  if (state.field.length > 0 || state.row.length > 0) endCsvRow(state);
  return state.rows;
}

const CSV_HEADER_DETAIL = "Header must be exactly Name, Sequence, Notes, Added";

function checkCsvHeader(
  records: readonly (readonly string[])[],
): { readonly ok: true } | CsvFailure {
  const header = records[0];
  if (
    header === undefined ||
    header.length !== CSV_HEADER.length ||
    header.some((value, index) => value.trim() !== CSV_HEADER[index])
  ) {
    return csvRefusal(
      "primer-library.invalid-csv-header",
      "$.header",
      CSV_HEADER_DETAIL,
      "The primer CSV header must be Name, Sequence, Notes, Added",
    );
  }
  return { ok: true };
}

function csvCell(record: readonly string[], index: number): string {
  return record[index] ?? "";
}

/** One data row: four columns, and an empty or UTC ISO-8601 `Added`. */
function parseCsvRow(
  record: readonly string[],
  index: number,
): { readonly ok: true; readonly row: CsvRow } | CsvFailure {
  if (record.length !== CSV_HEADER.length) {
    return csvRefusal(
      "primer-library.invalid-csv-row",
      `$.rows[${String(index)}]`,
      "Row must have exactly Name, Sequence, Notes and Added",
      `Primer CSV row ${String(index)} must have four columns`,
    );
  }
  const added = csvCell(record, 3);
  const createdAt = added.trim() === "" ? null : added.trim();
  if (createdAt !== null && !isTimestamp(createdAt)) {
    return csvRefusal(
      "primer-library.invalid-csv-timestamp",
      `$.rows[${String(index)}].added`,
      "Added must be a UTC ISO-8601 timestamp or empty",
      `Primer CSV row ${String(index)} has an invalid Added timestamp`,
    );
  }
  return {
    ok: true,
    row: {
      name: unescapeSpreadsheetField(csvCell(record, 0)),
      sequence: unescapeSpreadsheetField(csvCell(record, 1)),
      notes: unescapeSpreadsheetField(csvCell(record, 2)),
      createdAt,
    },
  };
}

/** Every non-blank data row, refusing the first malformed one. */
function collectCsvRows(
  records: readonly (readonly string[])[],
): { readonly ok: true; readonly rows: readonly CsvRow[] } | CsvFailure {
  const rows: CsvRow[] = [];
  for (let index = 1; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined) continue;
    if (record.length === 1 && record[0] === "") continue;
    const parsed = parseCsvRow(record, index);
    if (!parsed.ok) return parsed;
    rows.push(parsed.row);
  }
  return { ok: true, rows };
}

/** Parse an untrusted CSV produced by `serializePrimerCsv` or another tool. */
export function parsePrimerCsv(text: string): CsvParseResult {
  if (text.length > PRIMER_LIBRARY_LIMITS.maxCsvBytes) {
    return csvRefusal(
      "primer-library.csv-too-large",
      "$",
      `CSV must be at most ${String(PRIMER_LIBRARY_LIMITS.maxCsvBytes)} bytes`,
      "The primer CSV exceeds the supported size",
    );
  }
  const records = parseCsvRecords(text);
  if (records === null) {
    return csvRefusal(
      "primer-library.invalid-csv",
      "$",
      "Unterminated quoted field",
      "The primer CSV has an unterminated quoted field",
    );
  }
  if (records.length === 0) {
    return csvRefusal(
      "primer-library.invalid-csv",
      "$",
      "CSV has no header row",
      "The primer CSV is empty",
    );
  }
  const header = checkCsvHeader(records);
  if (!header.ok) return header;
  if (records.length - 1 > PRIMER_LIBRARY_LIMITS.maxEntries) {
    return csvRefusal(
      "primer-library.csv-too-many-rows",
      "$",
      `CSV must contain at most ${String(PRIMER_LIBRARY_LIMITS.maxEntries)} rows`,
      `The primer CSV exceeds ${String(PRIMER_LIBRARY_LIMITS.maxEntries)} rows`,
    );
  }
  return collectCsvRows(records);
}

function basenameOf(targetPath: string): string {
  const slash = Math.max(targetPath.lastIndexOf("/"), targetPath.lastIndexOf("\\"));
  return slash < 0 ? targetPath : targetPath.slice(slash + 1);
}

function failure(code: Parameters<typeof documentRefusal>[0], message: string): DocumentRefusal {
  return documentRefusal(code, message);
}

function corruptRefusal(parse: Extract<PrimerLibraryParseResult, { ok: false }>): DocumentRefusal {
  return documentRefusal("invalid-library", parse.message, parse.diagnostics);
}

export function createPrimerLibrary(ports: PrimerLibraryPorts): PrimerLibrary {
  function readState():
    | { readonly kind: "ok"; readonly entries: readonly PrimerLibraryEntry[] }
    | { readonly kind: "refused"; readonly refusal: DocumentRefusal } {
    let text: string | null;
    try {
      text = ports.files.readLibrary();
    } catch {
      return {
        kind: "refused",
        refusal: failure("invalid-library", "The primer library file could not be read"),
      };
    }
    const parsed = parsePrimerLibraryFile(text);
    if (!parsed.ok) return { kind: "refused", refusal: corruptRefusal(parsed) };
    return { kind: "ok", entries: parsed.entries };
  }

  function write(entries: readonly PrimerLibraryEntry[]): DocumentRefusal | null {
    const bytes = new TextEncoder().encode(serializePrimerLibraryFile(entries));
    // Never create a file the reader would refuse on the next launch: the
    // service must stay inside the same 8 MiB bound it enforces on load.
    if (bytes.length > PRIMER_LIBRARY_LIMITS.maxFileBytes) {
      return failure(
        "library-full",
        `The primer library would exceed the supported ${String(PRIMER_LIBRARY_LIMITS.maxFileBytes)} byte file size`,
      );
    }
    try {
      ports.files.writeLibrary(bytes);
      return null;
    } catch {
      return failure("library-failed", "The primer library file could not be written");
    }
  }

  function nameKey(name: string): string {
    return name.trim().toLowerCase();
  }

  function findByName(
    entries: readonly PrimerLibraryEntry[],
    name: string,
    exceptId?: string,
  ): PrimerLibraryEntry | undefined {
    const key = nameKey(name);
    return entries.find((entry) => entry.primerId !== exceptId && nameKey(entry.name) === key);
  }

  function mutationSuccess(entries: readonly PrimerLibraryEntry[]): PrimerLibraryMutationResponse {
    return { ok: true, entries };
  }

  function importSuccess(
    entries: readonly PrimerLibraryEntry[],
    added: number,
    skipped: number,
  ): PrimerLibraryImportResponse {
    return { ok: true, added, skipped, entries };
  }

  function mergeRows(
    entries: readonly PrimerLibraryEntry[],
    rows: readonly {
      readonly name: string;
      readonly sequence: string;
      readonly notes: string;
      readonly createdAt: Timestamp | null;
    }[],
    source: "csv" | "document",
  ):
    | { readonly kind: "failure"; readonly refusal: DocumentRefusal }
    | {
        readonly kind: "merged";
        readonly entries: readonly PrimerLibraryEntry[];
        readonly added: number;
        readonly skipped: number;
      } {
    const incomingNames = new Set<string>();
    const now = ports.clock.now();
    const additions: PrimerLibraryEntry[] = [];
    let skipped = 0;
    for (const [index, row] of rows.entries()) {
      const validated = validatePrimerInput({
        name: row.name,
        sequence: row.sequence,
        notes: row.notes,
      });
      if (!validated.ok) {
        const message =
          source === "csv"
            ? `Primer CSV row ${String(index + 1)}: ${validated.message}`
            : validated.message;
        return {
          kind: "failure",
          refusal: documentRefusal(validated.code, message, validated.diagnostics),
        };
      }
      const key = nameKey(validated.value.name);
      if (incomingNames.has(key)) {
        if (source === "document") {
          skipped += 1;
          continue;
        }
        return {
          kind: "failure",
          refusal: failure(
            "duplicate-primer-name",
            `The imported primers repeat the name ${JSON.stringify(validated.value.name)}`,
          ),
        };
      }
      incomingNames.add(key);
      if (findByName(entries, validated.value.name) !== undefined) {
        skipped += 1;
        continue;
      }
      additions.push({
        primerId: ports.ids.primerId(),
        name: validated.value.name,
        sequence: validated.value.sequence,
        notes: validated.value.notes,
        createdAt: row.createdAt ?? now,
        updatedAt: now,
      });
    }
    if (entries.length + additions.length > PRIMER_LIBRARY_LIMITS.maxEntries) {
      return {
        kind: "failure",
        refusal: failure(
          "library-full",
          `The primer library is limited to ${String(PRIMER_LIBRARY_LIMITS.maxEntries)} entries`,
        ),
      };
    }
    return {
      kind: "merged",
      entries: [...entries, ...additions],
      added: additions.length,
      skipped,
    };
  }

  return {
    list(): PrimerLibraryListResponse {
      const state = readState();
      if (state.kind === "refused") return state.refusal;
      return { ok: true, entries: state.entries };
    },

    add(payload: PrimerLibraryInput): PrimerLibraryMutationResponse {
      const state = readState();
      if (state.kind === "refused") return state.refusal;
      const validated = validatePrimerInput(payload);
      if (!validated.ok) {
        return documentRefusal(validated.code, validated.message, validated.diagnostics);
      }
      if (findByName(state.entries, validated.value.name) !== undefined) {
        return failure(
          "duplicate-primer-name",
          `A primer named ${JSON.stringify(validated.value.name)} already exists`,
        );
      }
      if (state.entries.length >= PRIMER_LIBRARY_LIMITS.maxEntries) {
        return failure(
          "library-full",
          `The primer library is limited to ${String(PRIMER_LIBRARY_LIMITS.maxEntries)} entries`,
        );
      }
      const now = ports.clock.now();
      const entries = [
        ...state.entries,
        {
          primerId: ports.ids.primerId(),
          name: validated.value.name,
          sequence: validated.value.sequence,
          notes: validated.value.notes,
          createdAt: now,
          updatedAt: now,
        },
      ];
      const writeFailure = write(entries);
      return writeFailure ?? mutationSuccess(entries);
    },

    update(payload: PrimerLibraryUpdatePayload): PrimerLibraryMutationResponse {
      const state = readState();
      if (state.kind === "refused") return state.refusal;
      if (!state.entries.some((entry) => entry.primerId === payload.primerId)) {
        return failure("unknown-primer", "Unknown primer library entry");
      }
      const validated = validatePrimerInput({
        name: payload.name,
        sequence: payload.sequence,
        notes: payload.notes,
      });
      if (!validated.ok) {
        return documentRefusal(validated.code, validated.message, validated.diagnostics);
      }
      if (findByName(state.entries, validated.value.name, payload.primerId) !== undefined) {
        return failure(
          "duplicate-primer-name",
          `A primer named ${JSON.stringify(validated.value.name)} already exists`,
        );
      }
      const now = ports.clock.now();
      const entries = state.entries.map((entry) =>
        entry.primerId === payload.primerId
          ? {
              ...entry,
              name: validated.value.name,
              sequence: validated.value.sequence,
              notes: validated.value.notes,
              updatedAt: now,
            }
          : entry,
      );
      const writeFailure = write(entries);
      return writeFailure ?? mutationSuccess(entries);
    },

    remove(payload: PrimerLibraryIdPayload): PrimerLibraryMutationResponse {
      const state = readState();
      if (state.kind === "refused") return state.refusal;
      const entries = state.entries.filter((entry) => entry.primerId !== payload.primerId);
      if (entries.length === state.entries.length) {
        return failure("unknown-primer", "Unknown primer library entry");
      }
      const writeFailure = write(entries);
      return writeFailure ?? mutationSuccess(entries);
    },

    importFromDocument(payload: PrimerLibraryImportPayload): PrimerLibraryImportResponse {
      const state = readState();
      if (state.kind === "refused") return state.refusal;
      if (ports.documents.info(payload.documentId) === null) {
        return failure("unknown-document", "Unknown document session");
      }
      const rows: {
        readonly name: string;
        readonly sequence: string;
        readonly notes: string;
        readonly createdAt: Timestamp | null;
      }[] = [];
      for (let index = 0; index < payload.primers.length; index += 1) {
        const primer: Primer | undefined = payload.primers[index];
        if (primer === undefined) continue;
        const validated = validatePrimerInput({
          name: primer.name,
          sequence: primer.sequence,
          notes: primer.notes,
        });
        if (!validated.ok) {
          return documentRefusal(
            validated.code,
            `Document primer ${JSON.stringify(primer.name)}: ${validated.message}`,
            validated.diagnostics,
          );
        }
        const parsed = primerSchema.safeParse(primer);
        if (!parsed.success) {
          return documentRefusal(
            "invalid-payload",
            `Document primer ${String(index + 1)} does not match the canonical primer contract`,
          );
        }
        rows.push({
          name: validated.value.name,
          sequence: validated.value.sequence,
          notes: validated.value.notes,
          createdAt: primer.dateAdded,
        });
      }
      const merged = mergeRows(state.entries, rows, "document");
      if (merged.kind === "failure") return merged.refusal;
      const writeFailure = write(merged.entries);
      if (writeFailure !== null) return writeFailure;
      return importSuccess(merged.entries, merged.added, merged.skipped);
    },

    async importCsv(): Promise<PrimerLibraryImportResponse> {
      const state = readState();
      if (state.kind === "refused") return state.refusal;
      const chosen = await ports.dialogs.pickCsvOpenPath();
      if (chosen === null) return failure("cancelled", "No primer CSV was chosen");
      const size = ports.files.sizeOf(chosen);
      if (size === null) return failure("file-unreadable", "The primer CSV could not be read");
      if (size > PRIMER_LIBRARY_LIMITS.maxCsvBytes) {
        return failure("file-too-large", "The primer CSV exceeds the supported size");
      }
      let text: string;
      try {
        text = ports.files.readText(chosen);
      } catch {
        return failure("file-unreadable", "The primer CSV could not be read");
      }
      const parsed = parsePrimerCsv(text);
      if (!parsed.ok) return corruptRefusal(parsed);
      const merged = mergeRows(state.entries, parsed.rows, "csv");
      if (merged.kind === "failure") return merged.refusal;
      const writeFailure = write(merged.entries);
      if (writeFailure !== null) return writeFailure;
      return importSuccess(merged.entries, merged.added, merged.skipped);
    },

    async exportCsv(): Promise<PrimerLibraryExportResponse> {
      const state = readState();
      if (state.kind === "refused") return state.refusal;
      const chosen = await ports.dialogs.pickCsvSavePath("primers.csv");
      if (chosen === null) return failure("cancelled", "No export path was chosen");
      const text = serializePrimerCsv(state.entries);
      try {
        ports.files.writeText(chosen, text);
      } catch {
        return failure("library-failed", "The primer CSV could not be written");
      }
      return {
        ok: true,
        fileName: basenameOf(chosen),
        entryCount: state.entries.length,
      };
    },
  };
}
