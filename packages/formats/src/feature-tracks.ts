/**
 * Feature-track readers: GFF3 and BED.
 *
 * A track file is annotation, not a molecule. Each reader converts every record
 * into one core `Feature` for one of the caller's target documents and returns
 * the features grouped by the sequence id the file names. No biology is
 * computed here: the only transformation is the coordinate conversion.
 *
 * Coordinates:
 * - GFF3 columns 4 and 5 are 1-based inclusive, so a record `100..200` becomes
 *   the core segment `[99, 200)`. A GFF3 record that does not name a forward,
 *   positive range (including a `start` after its `end`) is refused instead of
 *   being interpreted as an origin wrap; GFF3 has no wrap syntax.
 * - BED columns 2 and 3 are already 0-based half-open, so `100 200` becomes
 *   `[100, 200)` unchanged. A zero-length or reversed BED span is refused.
 *
 * Sequence-id resolution is an explicit alias lookup, never a heuristic: a
 * record's `seqid`/`chrom` must equal exactly one target's `documentId`,
 * `name`, or a stored format id (`metadata.fasta.id`, `metadata.genbank`
 * accession/version, `metadata.embl` id/accession/version). An id that matches
 * no target, or several, is refused by name so features cannot land on the
 * wrong molecule.
 *
 * GFF3 directives and `#` comments are skipped, and everything from a
 * `##FASTA` line onward is ignored: an embedded FASTA sequence is not a
 * sequence document and never becomes one here. A BED `track`/`browser` header
 * is skipped, but a `track offset=` header is refused by name because this
 * reader applies no coordinate offset and importing the raw coordinates would
 * place every feature on the wrong bases. A GTF attribute list (`key "value"`)
 * is refused rather than read as GFF3 and silently mis-attributed. BED fields
 * beyond column 6 encode thick/block structure that a single span cannot
 * represent, so those records are refused instead of being flattened.
 *
 * Feature fields the core model cannot carry (GFF3 score and phase, BED score)
 * are not computed or invented; the source column and file line are kept in
 * `metadata.featureTracks`. The reader validates each composed document with
 * `parseMoleculeDocument` before returning, so a caller can append the returned
 * features to the target and always satisfy the document contract.
 */
import {
  parseMoleculeDocument,
  type Diagnostic,
  type Feature,
  type JsonObject,
  type MoleculeDocument,
  type Qualifier,
  type Strand,
} from "@slapgene/core";

import { classifyLocation } from "./coordinates.js";
import { diagnostic, fail, succeed, warning, type CodecResult } from "./diagnostics.js";
import { FORMAT_LIMITS } from "./limits.js";

export type FeatureTrackFormat = "gff3" | "bed";

export interface FeatureTrackGroup {
  /** The target document the features belong to. */
  readonly documentId: string;
  /** The sequence id exactly as the track file wrote it. */
  readonly sequenceId: string;
  readonly features: readonly Feature[];
}

interface TrackRecord {
  /** 1-based source line, used in messages and feature ids. */
  readonly line: number;
  /** 0-based record position, used in diagnostic paths. */
  readonly ordinal: number;
  readonly sequenceId: string;
  readonly type: string;
  /** 0-based half-open segment. */
  readonly start: number;
  readonly end: number;
  readonly strand: Strand;
  readonly name: string;
  readonly qualifiers: readonly Qualifier[];
  readonly metadata: JsonObject;
}

const GFF3_COLUMN_COUNT = 9;
const BED_MAX_COLUMN_COUNT = 6;

function code(format: FeatureTrackFormat, reason: string): string {
  return `codec.${format}.${reason}`;
}

function decodeText(input: string | Uint8Array): string {
  const text = typeof input === "string" ? input : new TextDecoder("utf-8").decode(input);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function byteLengthOf(input: string | Uint8Array): number {
  return typeof input === "string" ? new TextEncoder().encode(input).length : input.byteLength;
}

function decodeGff3Value(value: string): string {
  if (!value.includes("%")) {
    return value;
  }
  try {
    return decodeURIComponent(value);
  } catch {
    // A literal percent that is not an escape is kept as written; refusing the
    // whole record over it would reject files the format permits.
    return value;
  }
}

function gff3KeyIssue(
  key: string,
  record: Pick<TrackRecord, "line" | "ordinal">,
  format: FeatureTrackFormat,
): Diagnostic | null {
  if (key.length >= 1 && key.length <= 256) {
    return null;
  }
  return diagnostic(
    code(format, "attribute-invalid"),
    `$.records[${String(record.ordinal)}].qualifiers`,
    `Line ${String(record.line)} has an attribute key of ${String(key.length)} characters; a qualifier key must be 1 to 256 characters`,
  );
}

function gff3ValueIssue(
  value: string,
  key: string,
  record: Pick<TrackRecord, "line" | "ordinal">,
  format: FeatureTrackFormat,
): Diagnostic | null {
  if (value.length <= 100_000) {
    return null;
  }
  return diagnostic(
    code(format, "attribute-invalid"),
    `$.records[${String(record.ordinal)}].qualifiers`,
    `Line ${String(record.line)} attribute ${JSON.stringify(key)} is ${String(value.length)} characters; the qualifier limit is 100000`,
  );
}

function attributeKey(entry: string, equals: number): string {
  return equals < 0 ? entry : entry.slice(0, equals);
}

function attributeValue(entry: string, equals: number): string {
  return equals < 0 ? "" : entry.slice(equals + 1);
}

function parseGff3Attributes(
  text: string,
  record: Pick<TrackRecord, "line" | "ordinal">,
  format: FeatureTrackFormat,
  diagnostics: Diagnostic[],
): Qualifier[] {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed === ".") {
    return [];
  }
  if (/^[A-Za-z_][\w.]*\s+"/u.test(trimmed)) {
    diagnostics.push(
      diagnostic(
        code(format, "gtf-unsupported"),
        `$.records[${String(record.ordinal)}]`,
        `Line ${String(record.line)} uses GTF attributes (key "value"); read it with a GTF reader instead of being mis-read as GFF3`,
      ),
    );
    return [];
  }
  const qualifiers: Qualifier[] = [];
  for (const part of trimmed.split(";")) {
    const entry = part.trim();
    if (entry.length === 0) {
      continue;
    }
    const equals = entry.indexOf("=");
    const key = decodeGff3Value(attributeKey(entry, equals));
    const keyIssue = gff3KeyIssue(key, record, format);
    if (keyIssue !== null) {
      diagnostics.push(keyIssue);
      continue;
    }
    const value = decodeGff3Value(attributeValue(entry, equals));
    const valueIssue = gff3ValueIssue(value, key, record, format);
    if (valueIssue !== null) {
      diagnostics.push(valueIssue);
      continue;
    }
    if (qualifiers.length >= 1_000) {
      diagnostics.push(
        diagnostic(
          code(format, "attribute-invalid"),
          `$.records[${String(record.ordinal)}].qualifiers`,
          `Line ${String(record.line)} has more than 1000 attributes; the feature qualifier limit is 1000`,
        ),
      );
      break;
    }
    qualifiers.push({ key, value });
  }
  return qualifiers;
}

function gff3Name(type: string, qualifiers: readonly Qualifier[]): string {
  for (const key of ["Name", "ID"]) {
    const match = qualifiers.find(
      (qualifier) => qualifier.key === key && qualifier.value.length > 0,
    );
    if (match !== undefined) {
      return match.value;
    }
  }
  return type;
}

function gff3TypeIssue(type: string, lineNumber: number, ordinal: number): Diagnostic | null {
  if (type.length === 0 || type === ".") {
    return diagnostic(
      code("gff3", "type-missing"),
      `$.records[${String(ordinal)}].type`,
      `Line ${String(lineNumber)} has no feature type in column 3`,
    );
  }
  if (type.length > 1024) {
    return diagnostic(
      code("gff3", "type-invalid"),
      `$.records[${String(ordinal)}].type`,
      `Line ${String(lineNumber)} feature type is ${String(type.length)} characters; the limit is 1024`,
    );
  }
  return null;
}

interface Gff3Range {
  readonly startInclusive: number;
  readonly endInclusive: number;
}

type Gff3RangeOutcome =
  | { readonly ok: true; readonly range: Gff3Range }
  | { readonly ok: false; readonly issue: Diagnostic };

function parseGff3Range(
  startText: string,
  endText: string,
  lineNumber: number,
  ordinal: number,
): Gff3RangeOutcome {
  if (!/^\d+$/u.test(startText) || !/^\d+$/u.test(endText)) {
    return {
      ok: false,
      issue: diagnostic(
        code("gff3", "range-invalid"),
        `$.records[${String(ordinal)}].range`,
        `Line ${String(lineNumber)} GFF3 coordinates ${JSON.stringify(startText)}..${JSON.stringify(endText)} are not positive integers`,
      ),
    };
  }
  const startInclusive = Number(startText);
  const endInclusive = Number(endText);
  if (
    !Number.isSafeInteger(startInclusive) ||
    !Number.isSafeInteger(endInclusive) ||
    startInclusive < 1 ||
    endInclusive < startInclusive
  ) {
    return {
      ok: false,
      issue: diagnostic(
        code("gff3", "range-invalid"),
        `$.records[${String(ordinal)}].range`,
        `Line ${String(lineNumber)} range ${startText}..${endText} is not a positive 1-based inclusive range (GFF3 has no origin wrap)`,
      ),
    };
  }
  return { ok: true, range: { startInclusive, endInclusive } };
}

function gff3Strand(
  strandText: string,
  lineNumber: number,
  ordinal: number,
  diagnostics: Diagnostic[],
): Strand {
  if (strandText === "-") {
    return "reverse";
  }
  if (strandText !== "+" && strandText !== ".") {
    diagnostics.push(
      warning(
        code("gff3", "strand-unknown"),
        `$.records[${String(ordinal)}].strand`,
        `Line ${String(lineNumber)} strand ${JSON.stringify(strandText)} is not +, - or .; the feature is placed on the forward strand`,
      ),
    );
  }
  return "forward";
}

function gff3SourceMetadata(source: string): JsonObject {
  return source.length === 0 || source === "." ? {} : { source };
}

/** One trimmed GFF3/BED column; a missing column reads as empty. */
function column(columns: readonly string[], index: number): string {
  return (columns[index] ?? "").trim();
}

/** Build one `TrackRecord` from a GFF3 data line, or null with a diagnostic. */
function parseGff3RecordLine(
  line: string,
  lineNumber: number,
  ordinal: number,
  diagnostics: Diagnostic[],
): TrackRecord | null {
  const columns = line.split("\t");
  if (columns.length !== GFF3_COLUMN_COUNT) {
    diagnostics.push(
      diagnostic(
        code("gff3", "column-count"),
        `$.records[${String(ordinal)}]`,
        `Line ${String(lineNumber)} has ${String(columns.length)} tab-separated columns; GFF3 requires exactly ${String(GFF3_COLUMN_COUNT)}`,
      ),
    );
    return null;
  }
  const sequenceId = column(columns, 0);
  const source = column(columns, 1);
  const type = column(columns, 2);
  const startText = column(columns, 3);
  const endText = column(columns, 4);
  const typeIssue = gff3TypeIssue(type, lineNumber, ordinal);
  if (typeIssue !== null) {
    diagnostics.push(typeIssue);
    return null;
  }
  const range = parseGff3Range(startText, endText, lineNumber, ordinal);
  if (!range.ok) {
    diagnostics.push(range.issue);
    return null;
  }
  const strand = gff3Strand(column(columns, 6), lineNumber, ordinal, diagnostics);
  const qualifiers = parseGff3Attributes(
    columns[8] ?? "",
    { line: lineNumber, ordinal },
    "gff3",
    diagnostics,
  );
  const name = gff3Name(type, qualifiers);
  if (name.length > 1024) {
    diagnostics.push(
      diagnostic(
        code("gff3", "name-invalid"),
        `$.records[${String(ordinal)}].name`,
        `Line ${String(lineNumber)} feature name is ${String(name.length)} characters; the limit is 1024`,
      ),
    );
    return null;
  }
  return {
    line: lineNumber,
    ordinal,
    sequenceId,
    type,
    start: range.range.startInclusive - 1,
    end: range.range.endInclusive,
    strand,
    name,
    qualifiers,
    metadata: {
      featureTracks: {
        format: "gff3",
        line: lineNumber,
        ...gff3SourceMetadata(source),
      },
    },
  };
}

function gff3VersionWarning(versionSeen: boolean, recordCount: number): Diagnostic | null {
  if (versionSeen || recordCount === 0) {
    return null;
  }
  return warning(
    code("gff3", "version-missing"),
    "$",
    "The file has no ##gff-version 3 directive; the 9-column records were read as GFF3",
  );
}

function parseGff3Records(text: string, diagnostics: Diagnostic[]): TrackRecord[] {
  const records: TrackRecord[] = [];
  let versionSeen = false;
  let inFasta = false;
  for (const [index, raw] of text.split(/\r\n|\r|\n/u).entries()) {
    if (inFasta) {
      continue;
    }
    const line = raw.replace(/\r$/u, "");
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (trimmed.startsWith("##FASTA")) {
      // The embedded sequence is not a document; nothing after this line is
      // annotation for a target the caller supplied.
      inFasta = true;
      continue;
    }
    if (trimmed.startsWith("#")) {
      if (/^##gff-version\s+3(?:\.\d+)?$/u.test(trimmed)) {
        versionSeen = true;
      }
      continue;
    }
    const record = parseGff3RecordLine(line, index + 1, records.length, diagnostics);
    if (record !== null) {
      records.push(record);
    }
  }
  const versionIssue = gff3VersionWarning(versionSeen, records.length);
  if (versionIssue !== null) {
    diagnostics.push(versionIssue);
  }
  return records;
}

function bedHeaderIssue(trimmed: string, lineNumber: number): Diagnostic | null {
  if (!/^(?:track|browser)\b/iu.test(trimmed)) {
    return null;
  }
  // SnapGene's BED import maps genomic coordinates with a `track offset`
  // line. This reader does no coordinate offsetting, so an offset header is
  // refused by name instead of being ignored and shifting every feature.
  if (!/^(?:track)\b/iu.test(trimmed) || !/\boffset\s*=/iu.test(trimmed)) {
    return null;
  }
  return diagnostic(
    code("bed", "offset-unsupported"),
    "$",
    `Line ${String(lineNumber)} track header declares offset=; coordinate offsets are not applied, so the track is refused instead of importing shifted features`,
  );
}

interface BedRange {
  readonly start: number;
  readonly end: number;
}

type BedRangeOutcome =
  | { readonly ok: true; readonly range: BedRange }
  | { readonly ok: false; readonly issue: Diagnostic };

function parseBedRange(
  startText: string,
  endText: string,
  lineNumber: number,
  ordinal: number,
): BedRangeOutcome {
  if (!/^\d+$/u.test(startText) || !/^\d+$/u.test(endText)) {
    return {
      ok: false,
      issue: diagnostic(
        code("bed", "range-invalid"),
        `$.records[${String(ordinal)}].range`,
        `Line ${String(lineNumber)} BED coordinates ${JSON.stringify(startText)} and ${JSON.stringify(endText)} are not non-negative integers`,
      ),
    };
  }
  const start = Number(startText);
  const end = Number(endText);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= end) {
    return {
      ok: false,
      issue: diagnostic(
        code("bed", "range-invalid"),
        `$.records[${String(ordinal)}].range`,
        `Line ${String(lineNumber)} BED span ${startText}-${endText} is not a non-empty 0-based half-open range`,
      ),
    };
  }
  return { ok: true, range: { start, end } };
}

function bedStrand(
  columns: readonly string[],
  lineNumber: number,
  ordinal: number,
  diagnostics: Diagnostic[],
): Strand {
  if (columns.length < 6) {
    return "forward";
  }
  const strandText = column(columns, 5);
  if (strandText === "-") {
    return "reverse";
  }
  if (strandText !== "+") {
    diagnostics.push(
      warning(
        code("bed", "strand-unknown"),
        `$.records[${String(ordinal)}].strand`,
        `Line ${String(lineNumber)} strand ${JSON.stringify(strandText)} is not + or -; the feature is placed on the forward strand`,
      ),
    );
  }
  return "forward";
}

interface BedName {
  readonly qualifiers: Qualifier[];
  readonly name: string;
}

function bedName(
  columns: readonly string[],
  sequenceId: string,
  start: number,
  end: number,
): BedName {
  const rawName = columns.length >= 4 ? column(columns, 3) : "";
  const hasName = rawName.length > 0 && rawName !== ".";
  return {
    qualifiers: hasName ? [{ key: "name", value: rawName }] : [],
    name: hasName ? rawName : `${sequenceId}:${String(start)}-${String(end)}`,
  };
}

/** Build one `TrackRecord` from a BED data line, or null with a diagnostic. */
function parseBedRecordLine(
  line: string,
  lineNumber: number,
  ordinal: number,
  diagnostics: Diagnostic[],
): TrackRecord | null {
  const columns = line.split("\t");
  if (columns.length < 3) {
    diagnostics.push(
      diagnostic(
        code("bed", "column-count"),
        `$.records[${String(ordinal)}]`,
        `Line ${String(lineNumber)} has ${String(columns.length)} tab-separated columns; BED requires at least 3 (chrom, chromStart, chromEnd)`,
      ),
    );
    return null;
  }
  if (columns.length > BED_MAX_COLUMN_COUNT) {
    diagnostics.push(
      diagnostic(
        code("bed", "unsupported-columns"),
        `$.records[${String(ordinal)}]`,
        `Line ${String(lineNumber)} has ${String(columns.length)} columns; BED fields beyond column ${String(BED_MAX_COLUMN_COUNT)} encode thick/block structure that one core span cannot represent, so the record is refused instead of flattened`,
      ),
    );
    return null;
  }
  const sequenceId = column(columns, 0);
  if (sequenceId.length === 0) {
    diagnostics.push(
      diagnostic(
        code("bed", "sequence-missing"),
        `$.records[${String(ordinal)}].sequenceId`,
        `Line ${String(lineNumber)} has no chrom value`,
      ),
    );
    return null;
  }
  const range = parseBedRange(column(columns, 1), column(columns, 2), lineNumber, ordinal);
  if (!range.ok) {
    diagnostics.push(range.issue);
    return null;
  }
  const strand = bedStrand(columns, lineNumber, ordinal, diagnostics);
  const named = bedName(columns, sequenceId, range.range.start, range.range.end);
  if (named.name.length > 1024) {
    diagnostics.push(
      diagnostic(
        code("bed", "name-invalid"),
        `$.records[${String(ordinal)}].name`,
        `Line ${String(lineNumber)} feature name is ${String(named.name.length)} characters; the limit is 1024`,
      ),
    );
    return null;
  }
  return {
    line: lineNumber,
    ordinal,
    sequenceId,
    type: "bed",
    start: range.range.start,
    end: range.range.end,
    strand,
    name: named.name,
    qualifiers: named.qualifiers,
    metadata: {
      featureTracks: { format: "bed", line: lineNumber },
    },
  };
}

function parseBedRecords(text: string, diagnostics: Diagnostic[]): TrackRecord[] {
  const records: TrackRecord[] = [];
  for (const [index, raw] of text.split(/\r\n|\r|\n/u).entries()) {
    const line = raw.replace(/\r$/u, "");
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    const headerIssue = bedHeaderIssue(trimmed, index + 1);
    if (headerIssue !== null) {
      diagnostics.push(headerIssue);
    }
    if (/^(?:track|browser)\b/iu.test(trimmed)) {
      continue;
    }
    const record = parseBedRecordLine(line, index + 1, records.length, diagnostics);
    if (record !== null) {
      records.push(record);
    }
  }
  return records;
}

function metadataRecord(document: MoleculeDocument, key: string): Record<string, unknown> | null {
  const value = document.metadata[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

/**
 * Explicit names a track record may use for a document: its identity, its
 * display name and the ids the source format stored when it was read.
 */
function aliasesFor(document: MoleculeDocument): string[] {
  const aliases = new Set<string>();
  const add = (value: unknown): void => {
    if (typeof value === "string" && value.length > 0) {
      aliases.add(value);
    }
  };
  add(document.documentId);
  add(document.name);
  const fasta = metadataRecord(document, "fasta");
  add(fasta?.["id"]);
  const genbank = metadataRecord(document, "genbank");
  add(genbank?.["accession"]);
  add(genbank?.["version"]);
  const embl = metadataRecord(document, "embl");
  add(embl?.["id"]);
  add(embl?.["accession"]);
  add(embl?.["version"]);
  return [...aliases];
}

interface TargetIndex {
  readonly byAlias: ReadonlyMap<string, readonly MoleculeDocument[]>;
  readonly known: readonly string[];
}

function buildTargetIndex(targets: readonly MoleculeDocument[]): TargetIndex {
  const byAlias = new Map<string, MoleculeDocument[]>();
  const known = new Set<string>();
  for (const document of targets) {
    const aliases = aliasesFor(document);
    for (const alias of aliases) {
      known.add(alias);
      const existing = byAlias.get(alias);
      if (existing === undefined) {
        byAlias.set(alias, [document]);
      } else if (!existing.includes(document)) {
        existing.push(document);
      }
    }
  }
  return { byAlias, known: [...known] };
}

function resolveTarget(
  index: TargetIndex,
  record: TrackRecord,
  format: FeatureTrackFormat,
  diagnostics: Diagnostic[],
): MoleculeDocument | null {
  const matches = index.byAlias.get(record.sequenceId) ?? [];
  const first = matches[0];
  if (matches.length === 1 && first !== undefined) {
    return first;
  }
  if (matches.length > 1) {
    diagnostics.push(
      diagnostic(
        code(format, "ambiguous-sequence"),
        `$.records[${String(record.ordinal)}].sequenceId`,
        `Line ${String(record.line)} sequence id ${JSON.stringify(record.sequenceId)} matches ${String(matches.length)} target documents; pass targets with distinct ids or names`,
      ),
    );
    return null;
  }
  const known = index.known
    .slice(0, 8)
    .map((alias) => JSON.stringify(alias))
    .join(", ");
  diagnostics.push(
    diagnostic(
      code(format, "unknown-sequence"),
      `$.records[${String(record.ordinal)}].sequenceId`,
      `Line ${String(record.line)} sequence id ${JSON.stringify(record.sequenceId)} matches no target document; known ids are ${known.length > 0 ? known : "(none)"}`,
    ),
  );
  return null;
}

function buildFeature(
  record: TrackRecord,
  target: MoleculeDocument,
  format: FeatureTrackFormat,
  diagnostics: Diagnostic[],
): Feature | null {
  const path = `$.records[${String(record.ordinal)}]`;
  const length = target.residues.length;
  if (record.start < 0) {
    diagnostics.push(
      diagnostic(
        code(format, "range-invalid"),
        path,
        `Line ${String(record.line)} segment starts at ${String(record.start)}; coordinates cannot be negative`,
      ),
    );
    return null;
  }
  if (record.end > length) {
    diagnostics.push(
      diagnostic(
        code(format, "range-out-of-range"),
        path,
        `Line ${String(record.line)} ends at ${String(record.end)} (0-based half-open) but target ${JSON.stringify(target.documentId)} has ${String(length)} residues`,
      ),
    );
    return null;
  }
  const classified = classifyLocation(
    [{ start: record.start, end: record.end }],
    target.topology,
    length,
    path,
  );
  diagnostics.push(...classified.diagnostics);
  if (classified.location === null) {
    return null;
  }
  return {
    id: `${format}:feature:${String(record.line)}`,
    name: record.name,
    type: record.type,
    strand: record.strand,
    location: classified.location,
    color: null,
    qualifiers: [...record.qualifiers],
    originNodeId: null,
    metadata: record.metadata,
  };
}

/**
 * Compose the target with the imported features and validate the result with
 * the document contract, so the reader never returns a feature the document
 * schema would reject.
 */
function validateComposed(
  target: MoleculeDocument,
  features: readonly Feature[],
  diagnostics: Diagnostic[],
): boolean {
  const validated = parseMoleculeDocument({
    ...target,
    features: [...target.features, ...features],
  });
  if (validated.ok) {
    return true;
  }
  for (const entry of validated.diagnostics) {
    diagnostics.push(
      diagnostic(
        entry.code,
        entry.path,
        `Target ${JSON.stringify(target.documentId)} with the imported features is invalid: ${entry.message}`,
        entry.severity,
      ),
    );
  }
  return false;
}

function trackPreflight(
  byteLength: number,
  targets: readonly MoleculeDocument[],
  format: FeatureTrackFormat,
): Diagnostic[] | null {
  if (byteLength === 0) {
    return [diagnostic(code(format, "empty-file"), "$", "File is empty")];
  }
  if (byteLength > FORMAT_LIMITS.maxFileBytes) {
    return [
      diagnostic(
        code(format, "too-large"),
        "$",
        `File is ${String(byteLength)} bytes; the limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ];
  }
  if (targets.length === 0) {
    return [
      diagnostic(
        code(format, "no-targets"),
        "$",
        "A feature track is annotation for a target document; pass at least one target",
      ),
    ];
  }
  return null;
}

interface TrackGroup {
  readonly sequenceId: string;
  readonly features: Feature[];
}

function groupTrackRecords(
  records: readonly TrackRecord[],
  targets: readonly MoleculeDocument[],
  format: FeatureTrackFormat,
  diagnostics: Diagnostic[],
): Map<MoleculeDocument, TrackGroup> {
  const index = buildTargetIndex(targets);
  const grouped = new Map<MoleculeDocument, TrackGroup>();
  for (const record of records) {
    const target = resolveTarget(index, record, format, diagnostics);
    if (target === null) {
      continue;
    }
    const feature = buildFeature(record, target, format, diagnostics);
    if (feature === null) {
      continue;
    }
    const existing = grouped.get(target);
    if (existing === undefined) {
      grouped.set(target, { sequenceId: record.sequenceId, features: [feature] });
    } else {
      existing.features.push(feature);
    }
  }
  return grouped;
}

function validatedGroups(
  grouped: ReadonlyMap<MoleculeDocument, TrackGroup>,
  diagnostics: Diagnostic[],
): FeatureTrackGroup[] {
  const groups: FeatureTrackGroup[] = [];
  for (const [target, group] of grouped) {
    if (!validateComposed(target, group.features, diagnostics)) {
      continue;
    }
    groups.push({
      documentId: target.documentId,
      sequenceId: group.sequenceId,
      features: group.features,
    });
  }
  return groups;
}

function parseTrackFile(
  input: string | Uint8Array,
  targets: readonly MoleculeDocument[],
  format: FeatureTrackFormat,
): CodecResult<readonly FeatureTrackGroup[]> {
  const preflight = trackPreflight(byteLengthOf(input), targets, format);
  if (preflight !== null) {
    return fail(preflight);
  }
  const text = decodeText(input);
  const diagnostics: Diagnostic[] = [];
  const records =
    format === "gff3" ? parseGff3Records(text, diagnostics) : parseBedRecords(text, diagnostics);
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }
  const groups = validatedGroups(
    groupTrackRecords(records, targets, format, diagnostics),
    diagnostics,
  );
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }
  if (groups.length === 0) {
    return fail([
      diagnostic(code(format, "no-records"), "$", `No ${format.toUpperCase()} record was found`),
    ]);
  }
  return succeed(groups, diagnostics);
}

/** Read a GFF3 file into core features grouped by the target document. */
export function parseGff3(
  input: string | Uint8Array,
  targets: readonly MoleculeDocument[],
): CodecResult<readonly FeatureTrackGroup[]> {
  return parseTrackFile(input, targets, "gff3");
}

/** Read a BED file into core features grouped by the target document. */
export function parseBed(
  input: string | Uint8Array,
  targets: readonly MoleculeDocument[],
): CodecResult<readonly FeatureTrackGroup[]> {
  return parseTrackFile(input, targets, "bed");
}
