/**
 * GenBank reader and writer.
 *
 * Structural parsing and writing use the pinned MIT `@teselagen/bio-parsers`
 * source from `web/ove` (its GenBank reader/writer are the materially tested
 * part of that library). Coordinates are converted explicitly from the
 * library's 0-based inclusive convention to core half-open spans.
 *
 * Qualifier order and repetition are recovered from the raw feature blocks:
 * the library folds `/label`, `/gene`, `/color` and repeated keys into a name,
 * color and notes object, which is not lossless enough for the core contract.
 * The extractor below reads only qualifier lines; all structural parsing still
 * comes from the library.
 *
 * Multi-record files are first-class: `parseGenbankDocuments` splits the file on
 * its `LOCUS` records and returns one document per record in file order.
 * `parseGenbank` is the one-record entry point over the same code and fails with
 * `codec.genbank.multiple-records` rather than truncating, so the two entry
 * points cannot drift.
 */
import {
  splitCircularRange,
  parseMoleculeDocument,
  type Diagnostic,
  type Feature,
  type FeatureLocation,
  type FeatureSegment,
  type JsonObject,
  type MoleculeDocument,
  type Qualifier,
  type Strand,
  type Topology,
} from "@slapgene/core";

import { classifyLocation, diskOrderForStrand } from "./coordinates.js";
import { diagnostic, fail, succeed, warning, type CodecResult } from "./diagnostics.js";
import { FORMAT_LIMITS } from "./limits.js";
import {
  genbankToJson,
  jsonToGenbank,
  type BioParserGenbankFeature,
  type BioParserParsedSequence,
  type BioParserFeatureForWrite,
} from "./vendor/bio-parsers.js";

export interface GenbankParseOptions {
  readonly documentId: string;
  readonly revision: number;
  readonly name?: string;
}

interface RawQualifier {
  readonly key: string;
  readonly value: string;
}

interface RawFeatureQualifiers {
  readonly qualifiers: readonly RawQualifier[];
  readonly hasLabel: boolean;
  readonly labelColor: string | null;
}

interface GenbankMetadata {
  readonly division: string | null;
  readonly definition: string | null;
  readonly accession: string | null;
  readonly version: string | null;
  readonly extraLines: readonly string[];
  readonly comments: readonly string[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readGenbankMetadata(metadata: JsonObject): GenbankMetadata {
  const root = asRecord(metadata["genbank"]) ?? {};
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  return {
    division: typeof root["division"] === "string" ? root["division"] : null,
    definition: typeof root["definition"] === "string" ? root["definition"] : null,
    accession: typeof root["accession"] === "string" ? root["accession"] : null,
    version: typeof root["version"] === "string" ? root["version"] : null,
    extraLines: strings(root["extraLines"]),
    comments: strings(root["comments"]),
  };
}

/**
 * GenBank places feature keys at a fixed column, but files in the wild use
 * different indentation (the pinned library reads it dynamically too). Detect
 * the first feature line's indent instead of assuming five spaces.
 */
function featureIndent(lines: readonly string[]): number {
  let inFeatures = false;
  for (const line of lines) {
    if (/^\s*FEATURES\b/u.test(line)) {
      inFeatures = true;
      continue;
    }
    if (!inFeatures) {
      continue;
    }
    if (/^\s*(ORIGIN|CONTIG|BASE COUNT|\/\/)/u.test(line)) {
      return 5;
    }
    const match = /^( +)\S/u.exec(line);
    if (match?.[1] !== undefined) {
      return match[1].length;
    }
  }
  return 5;
}

function isFeatureStart(line: string, indent: number): boolean {
  return line.length > indent && line.startsWith(" ".repeat(indent)) && line.charAt(indent) !== " ";
}

interface RawQualifierStart {
  readonly key: string;
  readonly value: string;
  /** True when the value's closing quote was on the same line. */
  readonly complete: boolean;
}

/** Parse one `/key[=value]` line, or null when it is not a qualifier line. */
function parseQualifierStart(trimmed: string): RawQualifierStart | null {
  const match = /^\/([^\s=]+)(?:=(.*))?$/u.exec(trimmed);
  if (match === null || match[1] === undefined) {
    return null;
  }
  const key = match[1];
  let value = match[2] ?? "";
  if (!value.startsWith('"')) {
    return { key, value, complete: true };
  }
  value = value.slice(1);
  if (!value.endsWith('"')) {
    return { key, value, complete: false };
  }
  return { key, value: value.slice(0, -1), complete: true };
}

/** Extend a wrapped qualifier with its next line, finishing it on the close quote. */
function advanceRawQualifier(
  current: { qualifiers: RawQualifier[]; hasLabel: boolean; labelColor: string | null } | null,
  pending: { key: string; value: string },
  line: string,
  qualifierIndent: number,
): { key: string; value: string } | null {
  const extended = extendRawQualifier(pending, continuationText(line, qualifierIndent));
  return extended.complete ? finishRawQualifier(current, extended.pending) : extended.pending;
}

/**
 * Recover ordered qualifiers from the raw GenBank feature blocks. This is not a
 * structural parser: it only recognises the detected FEATURES indentation and
 * the `/key=value` grammar, including wrapped values and repeated keys.
 */
function extractFeatureQualifiers(text: string): RawFeatureQualifiers[] {
  const lines = text.split(/\r\n|\r|\n/u);
  const indent = featureIndent(lines);
  // GenBank qualifier lines use the feature indent plus 16 spaces. Strip only
  // that indentation so a value that legitimately starts with a space (which
  // the pinned writer can produce at a wrap boundary) survives.
  const qualifierIndent = indent + 16;
  const features: RawFeatureQualifiers[] = [];
  let inFeatures = false;
  let current: { qualifiers: RawQualifier[]; hasLabel: boolean; labelColor: string | null } | null =
    null;
  let pending: { key: string; value: string } | null = null;

  for (const line of lines) {
    if (/^\s*FEATURES\b/u.test(line)) {
      inFeatures = true;
      continue;
    }
    if (!inFeatures) {
      continue;
    }
    if (/^\s*(ORIGIN|CONTIG|BASE COUNT|\/\/)/u.test(line)) {
      pending = finishRawQualifier(current, pending);
      break;
    }
    if (isFeatureStart(line, indent)) {
      pending = finishRawQualifier(current, pending);
      current = { qualifiers: [], hasLabel: false, labelColor: null };
      features.push(current);
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.startsWith("/")) {
      pending = applyQualifierLine(current, pending, trimmed);
      continue;
    }
    if (pending !== null) {
      pending = advanceRawQualifier(current, pending, line, qualifierIndent);
    }
  }
  finishRawQualifier(current, pending);
  return features;
}

/** Record the pending qualifier on the current feature and clear it. */
function finishRawQualifier(
  current: { qualifiers: RawQualifier[]; hasLabel: boolean; labelColor: string | null } | null,
  pending: { key: string; value: string } | null,
): null {
  if (current !== null && pending !== null) {
    current.qualifiers.push({ key: pending.key, value: pending.value });
    if (pending.key === "label") {
      current.hasLabel = true;
    }
    if (pending.key === "labelColor") {
      current.labelColor = pending.value;
    }
  }
  return null;
}

function applyQualifierLine(
  current: { qualifiers: RawQualifier[]; hasLabel: boolean; labelColor: string | null } | null,
  pending: { key: string; value: string } | null,
  trimmed: string,
): { key: string; value: string } | null {
  const cleared = finishRawQualifier(current, pending);
  const start = parseQualifierStart(trimmed);
  if (start === null) {
    return cleared;
  }
  const qualifier = { key: start.key, value: start.value };
  return start.complete ? finishRawQualifier(current, qualifier) : qualifier;
}

/** The physical text of a wrapped qualifier line, with its indent stripped. */
function continuationText(line: string, qualifierIndent: number): string {
  return line.length >= qualifierIndent && line.startsWith(" ".repeat(qualifierIndent))
    ? line.slice(qualifierIndent)
    : line.trimStart();
}

/** Append a continuation chunk; `complete` when it closed the quoted value. */
function extendRawQualifier(
  pending: { key: string; value: string },
  continuation: string,
): { readonly pending: { key: string; value: string }; readonly complete: boolean } {
  if (!continuation.endsWith('"')) {
    return {
      pending: { key: pending.key, value: `${pending.value}${continuation}` },
      complete: false,
    };
  }
  return {
    pending: { key: pending.key, value: `${pending.value}${continuation.slice(0, -1)}` },
    complete: true,
  };
}

const FEATURES_HEADER = /^\s*FEATURES\b/u;
const FEATURES_END = /^\s*(ORIGIN|CONTIG|BASE COUNT|\/\/)/u;

/**
 * Walk the location lines of every feature block, in file order. The scan
 * stops at the first section that ends the feature table.
 */
function walkFeatureLocations(
  text: string,
  visit: (line: string, featureIndex: number) => void,
): void {
  const lines = text.split(/\r\n|\r|\n/u);
  const indent = featureIndent(lines);
  let inFeatures = false;
  let inLocation = false;
  let featureIndex = 0;
  for (const line of lines) {
    if (FEATURES_HEADER.test(line)) {
      inFeatures = true;
      continue;
    }
    if (!inFeatures) {
      continue;
    }
    if (FEATURES_END.test(line)) {
      break;
    }
    if (isFeatureStart(line, indent)) {
      featureIndex += 1;
      inLocation = true;
    } else if (line.trim().startsWith("/")) {
      inLocation = false;
      continue;
    }
    if (!inLocation) {
      continue;
    }
    visit(line, featureIndex - 1);
  }
}

function scanLocationSyntax(text: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  walkFeatureLocations(text, (line, featureIndex) => {
    if (/[<>^]|order\s*\(|bond\s*\(/u.test(line)) {
      diagnostics.push(
        warning(
          "codec.genbank.location-syntax-unsupported",
          `$.features[${String(featureIndex)}].location`,
          "Feature location uses a partial/order/bond marker that the core span model cannot express exactly; the library's numeric interpretation is used",
        ),
      );
    }
  });
  return diagnostics;
}

function extractLocusDivision(text: string): string | null {
  const line = text.split(/\r\n|\r|\n/u).find((entry) => /^LOCUS\b/u.test(entry));
  if (line === undefined) {
    return null;
  }
  const tokens = line.trim().split(/\s+/u);
  const candidate = tokens[6];
  if (candidate === undefined) {
    return null;
  }
  // The LOCUS date is the final token; a division is the token before it.
  if (/^\d{2}-[A-Z]{3}-\d{4}$/iu.test(candidate)) {
    return null;
  }
  return candidate;
}

/**
 * The library clamps an out-of-range feature to the sequence end and reports a
 * message instead of failing. Core must never receive a silently repaired
 * location, so raw location numbers are checked before mapping.
 */
function scanFeatureLocationBounds(text: string, sequenceLength: number): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  walkFeatureLocations(text, (line, featureIndex) => {
    for (const match of line.matchAll(/\d+/gu)) {
      const position = Number(match[0]);
      if (!Number.isSafeInteger(position) || position < 1 || position > sequenceLength) {
        diagnostics.push(
          diagnostic(
            "codec.genbank.location-out-of-bounds",
            `$.features[${String(featureIndex)}].location`,
            `Location position ${String(position)} is outside the ${String(sequenceLength)} residue molecule`,
          ),
        );
      }
    }
  });
  return diagnostics;
}

function groupQualifiers(raw: readonly RawQualifier[]): Map<string, string[]> {
  const grouped = new Map<string, string[]>();
  for (const qualifier of raw) {
    const values = grouped.get(qualifier.key);
    if (values === undefined) {
      grouped.set(qualifier.key, [qualifier.value]);
    } else {
      values.push(qualifier.value);
    }
  }
  return grouped;
}

/** The feature's display label: the first /label, when it carries one. */
function labeledQualifiers(grouped: Map<string, string[]>, name: string): Qualifier[] {
  const firstLabel = grouped.get("label")?.[0];
  if (firstLabel !== undefined) {
    return [{ key: "label", value: firstLabel }];
  }
  if (name.length > 0) {
    // The library derives a display name from gene/product/note; keeping it as
    // the feature name is enough. No label qualifier is invented on import.
  }
  return [];
}

function remainingQualifiers(grouped: Map<string, string[]>): Qualifier[] {
  const result: Qualifier[] = [];
  for (const [key, values] of grouped) {
    if (key === "label" || key === "color" || key === "labelColor") {
      continue;
    }
    for (const value of values) {
      result.push({ key, value });
    }
  }
  return result;
}

/** Repeated labels, colors and label colors keep their original order. */
function trailingQualifiers(grouped: Map<string, string[]>): Qualifier[] {
  return [
    ...(grouped.get("label") ?? []).slice(1).map((value) => ({ key: "label", value })),
    ...(grouped.get("color") ?? []).map((value) => ({ key: "color", value })),
    ...(grouped.get("labelColor") ?? []).map((value) => ({ key: "labelColor", value })),
  ];
}

function canonicalizeQualifiers(raw: readonly RawQualifier[], name: string): Qualifier[] {
  const grouped = groupQualifiers(raw);
  return [
    ...labeledQualifiers(grouped, name),
    ...remainingQualifiers(grouped),
    ...trailingQualifiers(grouped),
  ];
}

interface ConvertedLocation {
  readonly location: FeatureLocation | null;
  readonly diagnostics: readonly Diagnostic[];
}

function convertWrappedLocation(
  start: number,
  end: number,
  moleculeLength: number,
  topology: Topology,
  path: string,
): ConvertedLocation {
  if (topology !== "circular") {
    return {
      location: null,
      diagnostics: [
        diagnostic(
          "codec.genbank.wrap-on-linear",
          path,
          "Feature wraps the origin but the record is linear",
        ),
      ],
    };
  }
  try {
    const split = splitCircularRange(start, end + 1, moleculeLength);
    const segments = split.segments.map((segment) => ({ start: segment.start, end: segment.end }));
    const classified = classifyLocation(segments, topology, moleculeLength, path);
    return { location: classified.location, diagnostics: classified.diagnostics };
  } catch (error) {
    return {
      location: null,
      diagnostics: [
        diagnostic(
          "codec.genbank.location-out-of-bounds",
          path,
          error instanceof Error ? error.message : String(error),
        ),
      ],
    };
  }
}

function convertMultiLocations(
  feature: BioParserGenbankFeature,
  moleculeLength: number,
  topology: Topology,
  strand: Strand,
  path: string,
): ConvertedLocation {
  const diagnostics: Diagnostic[] = [];
  const rawLocations = (feature.locations ?? []).map((location) => ({
    start: location.start,
    end: location.end,
  }));
  const segments: FeatureSegment[] = [];
  for (const [index, location] of rawLocations.entries()) {
    if (
      !Number.isSafeInteger(location.start) ||
      !Number.isSafeInteger(location.end) ||
      location.start < 0 ||
      location.end < location.start ||
      location.end >= moleculeLength
    ) {
      diagnostics.push(
        diagnostic(
          "codec.genbank.location-out-of-bounds",
          `${path}.segments[${String(index)}]`,
          `Location ${String(location.start)}..${String(location.end)} is outside the ${String(moleculeLength)} residue molecule`,
        ),
      );
      continue;
    }
    segments.push({ start: location.start, end: location.end + 1 });
  }
  if (diagnostics.length > 0) {
    return { location: null, diagnostics };
  }
  const ordered = strand === "reverse" ? [...segments].reverse() : segments;
  const classified = classifyLocation(ordered, topology, moleculeLength, path);
  return { location: classified.location, diagnostics: classified.diagnostics };
}

function convertSingleLocation(
  feature: BioParserGenbankFeature,
  moleculeLength: number,
  topology: Topology,
  path: string,
): ConvertedLocation {
  const start = feature.start;
  const end = feature.end;
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end >= moleculeLength
  ) {
    return {
      location: null,
      diagnostics: [
        diagnostic(
          "codec.genbank.location-out-of-bounds",
          path,
          `Feature location ${String(start)}..${String(end)} is outside the ${String(moleculeLength)} residue molecule`,
        ),
      ],
    };
  }
  if (end < start) {
    // The library merges an origin-spanning pair into one inverted range.
    return convertWrappedLocation(start, end, moleculeLength, topology, path);
  }
  const segment: FeatureSegment = { start, end: end + 1 };
  const classified = classifyLocation([segment], topology, moleculeLength, path);
  return { location: classified.location, diagnostics: classified.diagnostics };
}

function convertFeatureLocation(
  feature: BioParserGenbankFeature,
  moleculeLength: number,
  topology: Topology,
  strand: Strand,
  path: string,
): ConvertedLocation {
  const hasMultipleLocations = feature.locations !== undefined && feature.locations.length > 1;
  return hasMultipleLocations
    ? convertMultiLocations(feature, moleculeLength, topology, strand, path)
    : convertSingleLocation(feature, moleculeLength, topology, path);
}

function notesFallback(feature: BioParserGenbankFeature): RawQualifier[] {
  const qualifiers: RawQualifier[] = [];
  for (const [key, values] of Object.entries(feature.notes ?? {})) {
    for (const value of values) {
      qualifiers.push({ key, value: String(value) });
    }
  }
  return qualifiers;
}

/** Accession declared by a parsed record, or null when the record has none. */
function accessionOf(document: MoleculeDocument): string | null {
  const value = readGenbankMetadata(document.metadata).accession;
  return value !== null && value.length > 0 ? value : null;
}

/**
 * Split concatenated records on their `LOCUS` line. Horizontal whitespace
 * before the keyword is accepted and removed from that line, because the pinned
 * reader splits the LOCUS fields on whitespace and would otherwise read the
 * keyword itself as the locus name and miss the declared length. Content before
 * the first `LOCUS` becomes its own chunk so the record parser reports it
 * instead of dropping it. A file with no `LOCUS` becomes one chunk and fails
 * through the same path the single-record reader uses. The line splitter
 * matches the pinned reader (`\r?\n`); a file whose separators are literal
 * `\n` escapes therefore stays one line and keeps the reader's own fallback.
 *
 * Exported so the molecule-document dispatcher localises a bad record with the
 * same boundaries instead of growing a second splitter.
 */
export function splitGenbankRecords(text: string): string[] {
  const chunks: string[][] = [];
  let current: string[] | null = null;
  for (const line of text.split(/\r?\n/u)) {
    if (/^[ \t]*LOCUS\b/u.test(line)) {
      current = [line.replace(/^[ \t]+/u, "")];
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

function recordDocumentId(base: string, index: number, total: number): string {
  return total === 1 ? base : `${base}:${String(index + 1)}`;
}

/** File-level refusals that must precede record parsing. */
function genbankPreflight(text: string): Diagnostic[] | null {
  if (text.length === 0) {
    return [diagnostic("codec.genbank.empty-file", "$", "File is empty")];
  }
  const byteLength = new TextEncoder().encode(text).length;
  if (byteLength > FORMAT_LIMITS.maxFileBytes) {
    return [
      diagnostic(
        "codec.genbank.too-large",
        "$",
        `File is ${String(byteLength)} bytes; the limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ];
  }
  // The pinned reader silently strips a NUL from the sequence block. Rejecting
  // C0 controls on the raw text keeps a hostile byte from becoming a clean
  // record with a shorter, silently repaired sequence.
  // eslint-disable-next-line no-control-regex -- the guard must match the C0 controls that are not residues
  const forbiddenControl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.exec(text);
  if (forbiddenControl !== null) {
    return [
      diagnostic(
        "codec.genbank.invalid-residues",
        "$.residues",
        `Record contains control character U+${(forbiddenControl[0].codePointAt(0) ?? 0).toString(16).padStart(4, "0").toUpperCase()}`,
      ),
    ];
  }
  return null;
}

function recordOptionsFor(
  options: GenbankParseOptions,
  index: number,
  total: number,
): GenbankParseOptions {
  if (total === 1) {
    return options;
  }
  return {
    documentId: recordDocumentId(options.documentId, index, total),
    revision: options.revision,
  };
}

function parseGenbankChunks(
  chunks: readonly string[],
  options: GenbankParseOptions,
): CodecResult<readonly MoleculeDocument[]> {
  const documents: MoleculeDocument[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const [index, chunk] of chunks.entries()) {
    const parsed = parseGenbankRecord(chunk, recordOptionsFor(options, index, chunks.length));
    if (!parsed.ok) {
      return fail([...diagnostics, ...parsed.diagnostics]);
    }
    diagnostics.push(...parsed.diagnostics);
    documents.push(parsed.value);
  }
  return succeed(documents, diagnostics);
}

function accessionsByRecord(documents: readonly MoleculeDocument[]): Map<string, number[]> {
  const accessions = new Map<string, number[]>();
  for (const [index, document] of documents.entries()) {
    const accession = accessionOf(document);
    if (accession === null) {
      continue;
    }
    const records = accessions.get(accession);
    if (records === undefined) {
      accessions.set(accession, [index]);
    } else {
      records.push(index);
    }
  }
  return accessions;
}

function duplicateAccessionDiagnostics(documents: readonly MoleculeDocument[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const [accession, records] of accessionsByRecord(documents)) {
    if (records.length < 2) {
      continue;
    }
    const positions = records.map((index) => String(index + 1)).join(" and ");
    diagnostics.push(
      diagnostic(
        "codec.genbank.duplicate-accession",
        `$.records[${String(records[1] ?? 0)}].metadata.genbank.accession`,
        `Accession ${JSON.stringify(accession)} is declared by records ${positions}; each record in a multi-record file must have a distinct accession`,
      ),
    );
  }
  return diagnostics;
}

export function parseGenbankDocuments(
  text: string,
  options: GenbankParseOptions,
): CodecResult<readonly MoleculeDocument[]> {
  const preflight = genbankPreflight(text);
  if (preflight !== null) {
    return fail(preflight);
  }
  const chunks = splitGenbankRecords(text);
  if (chunks.length === 0) {
    return fail([diagnostic("codec.genbank.no-records", "$", "No GenBank record was found")]);
  }
  const parsed = parseGenbankChunks(chunks, options);
  if (!parsed.ok) {
    return parsed;
  }
  const duplicates = duplicateAccessionDiagnostics(parsed.value);
  if (duplicates.length > 0) {
    return fail([...parsed.diagnostics, ...duplicates]);
  }
  return succeed(parsed.value, parsed.diagnostics);
}

export function parseGenbank(
  text: string,
  options: GenbankParseOptions,
): CodecResult<MoleculeDocument> {
  const parsed = parseGenbankDocuments(text, options);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.value.length > 1) {
    return fail([
      diagnostic(
        "codec.genbank.multiple-records",
        "$",
        `GenBank file contains ${String(parsed.value.length)} records; a MoleculeDocument holds one molecule. Use parseGenbankDocuments for multi-record input`,
      ),
      ...parsed.diagnostics,
    ]);
  }
  const document = parsed.value[0];
  if (document === undefined) {
    return fail([diagnostic("codec.genbank.no-records", "$", "No GenBank record was found")]);
  }
  return succeed(document, parsed.diagnostics);
}

/** Human-readable text for a library result that carried no sequence. */
function parseFailureMessage(result: ReturnType<typeof genbankToJson>[number] | undefined): string {
  return result?.messages?.join("; ") ?? "unknown parser failure";
}

/** Run the pinned reader and unwrap its single-record envelope. */
function runLibraryParser(text: string): CodecResult<{
  readonly parsed: BioParserParsedSequence;
  readonly messages: readonly string[];
}> {
  let results: ReturnType<typeof genbankToJson>;
  try {
    // Keep primer_bind annotations in the feature list. Without this option the
    // library moves them into a separate `primers` array and they would vanish
    // from the core document.
    results = genbankToJson(text, { primersAsFeatures: true });
  } catch (error) {
    return fail([
      diagnostic(
        "codec.genbank.parse-failed",
        "$",
        error instanceof Error ? error.message : String(error),
      ),
    ]);
  }
  if (results.length === 0) {
    return fail([diagnostic("codec.genbank.no-records", "$", "No GenBank record was found")]);
  }
  if (results.length > 1) {
    return fail([
      diagnostic(
        "codec.genbank.multiple-records",
        "$",
        `GenBank file contains ${String(results.length)} records; a MoleculeDocument holds one molecule`,
      ),
    ]);
  }
  const result = results[0];
  if (result === undefined || result.success !== true || result.parsedSequence === undefined) {
    return fail([
      diagnostic(
        "codec.genbank.parse-failed",
        "$",
        `GenBank parsing failed: ${parseFailureMessage(result)}`,
      ),
    ]);
  }
  return succeed({ parsed: result.parsedSequence, messages: result.messages ?? [] });
}

function libraryMessageDiagnostics(messages: readonly string[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const message of messages) {
    if (typeof message === "string" && message.trim().length > 0) {
      diagnostics.push(warning("codec.genbank.library-message", "$", message));
    }
  }
  return diagnostics;
}

/** Protein and RNA records are outside this codec's scope. */
function moleculeFailure(parsed: BioParserParsedSequence): Diagnostic | null {
  if (parsed.isProtein === true || parsed.type === "protein" || parsed.type === "AA") {
    return diagnostic(
      "codec.genbank.molecule-unsupported",
      "$.molecule",
      "Protein GenBank records are out of scope for the DNA codec",
    );
  }
  if (
    parsed.isRna === true ||
    parsed.type === "RNA" ||
    (typeof parsed.sequenceTypeFromLocus === "string" &&
      parsed.sequenceTypeFromLocus.toUpperCase().includes("RNA"))
  ) {
    return diagnostic(
      "codec.genbank.molecule-unsupported",
      "$.molecule",
      "RNA GenBank records are out of scope for the DNA codec",
    );
  }
  return null;
}

function sequenceResidues(parsed: BioParserParsedSequence): CodecResult<{
  readonly rawSequence: string;
  readonly residues: string;
}> {
  const rawSequence = Array.isArray(parsed.sequence)
    ? parsed.sequence.join("")
    : (parsed.sequence ?? "");
  if (typeof rawSequence !== "string") {
    return fail([
      diagnostic("codec.genbank.sequence-missing", "$.residues", "Record has no sequence"),
    ]);
  }
  const residues = rawSequence.toUpperCase();
  if (residues.length === 0) {
    return fail([
      diagnostic("codec.genbank.sequence-missing", "$.residues", "Record has no sequence"),
    ]);
  }
  return succeed({ rawSequence, residues });
}

/** Length refusals: the cap, then the LOCUS declaration against the ORIGIN. */
function sequenceIssue(text: string, residues: string): Diagnostic | null {
  if (residues.length > FORMAT_LIMITS.maxResidues) {
    return diagnostic(
      "codec.genbank.residues-too-long",
      "$.residues",
      `Sequence has ${String(residues.length)} residues; the limit is ${String(FORMAT_LIMITS.maxResidues)}`,
    );
  }
  // The LOCUS line is the record's own declaration. The pinned reader accepts a
  // short ORIGIN without complaint, which would silently repair a truncated or
  // forged file; compare the declaration before building a document.
  const declaredLength = /^LOCUS\s+\S+\s+(\d+)\s+bp\b/mu.exec(text)?.[1];
  if (declaredLength !== undefined && Number(declaredLength) !== residues.length) {
    return diagnostic(
      "codec.genbank.length-mismatch",
      "$.residues",
      `LOCUS declares ${declaredLength} bp but the sequence has ${String(residues.length)} residues`,
    );
  }
  return null;
}

/** Warn when raw qualifier blocks cannot be matched to parsed features. */
function qualifierAlignmentWarning(
  rawFeatures: readonly RawFeatureQualifiers[],
  libraryFeatures: readonly BioParserGenbankFeature[],
): Diagnostic | null {
  if (rawFeatures.length === libraryFeatures.length || libraryFeatures.length === 0) {
    return null;
  }
  return warning(
    "codec.genbank.qualifier-alignment",
    "$.features",
    `Recovered ${String(rawFeatures.length)} raw qualifier blocks for ${String(libraryFeatures.length)} parsed features; falling back to the library notes`,
  );
}

function featureStrand(feature: BioParserGenbankFeature): Strand {
  return feature.strand === -1 ? "reverse" : "forward";
}

function featureType(feature: BioParserGenbankFeature): string {
  return typeof feature.type === "string" && feature.type.length > 0
    ? feature.type
    : "misc_feature";
}

function featureName(
  feature: BioParserGenbankFeature,
  raw: RawFeatureQualifiers | undefined,
): string {
  const libraryName =
    typeof feature.name === "string" && feature.name.length > 0 ? feature.name : "Untitled Feature";
  const rawLabel = raw?.qualifiers.find((qualifier) => qualifier.key === "label")?.value;
  // The raw /label is authoritative for the display name. The library rewrites
  // some characters (for example a backslash to a space), which would otherwise
  // make the name and the label qualifier disagree on save.
  return rawLabel !== undefined && rawLabel.length > 0 && rawLabel.length <= 1024
    ? rawLabel
    : libraryName;
}

function labelColorOf(
  raw: RawFeatureQualifiers | undefined,
  feature: BioParserGenbankFeature,
): string | null {
  return (
    raw?.labelColor ?? (typeof feature["labelColor"] === "string" ? feature["labelColor"] : null)
  );
}

function buildGenbankFeature(
  feature: BioParserGenbankFeature,
  raw: RawFeatureQualifiers | undefined,
  index: number,
  location: Feature["location"],
): Feature {
  const name = featureName(feature, raw);
  const qualifiers = canonicalizeQualifiers(raw?.qualifiers ?? notesFallback(feature), name);
  return {
    id: `genbank:feature:${String(index + 1)}`,
    name,
    type: featureType(feature),
    strand: featureStrand(feature),
    location,
    color: typeof feature.color === "string" ? feature.color : null,
    qualifiers,
    originNodeId: null,
    metadata: {
      genbank: {
        hasLabel: raw?.hasLabel ?? qualifiers.some((qualifier) => qualifier.key === "label"),
        labelColor: labelColorOf(raw, feature),
      },
    },
  };
}

function buildGenbankFeatures(
  libraryFeatures: readonly BioParserGenbankFeature[],
  rawFeatures: readonly RawFeatureQualifiers[],
  qualifiersAligned: boolean,
  residueLength: number,
  topology: Topology,
  diagnostics: Diagnostic[],
): Feature[] {
  const features: Feature[] = [];
  for (const [index, feature] of libraryFeatures.entries()) {
    const path = `$.features[${String(index)}]`;
    const converted = convertFeatureLocation(
      feature,
      residueLength,
      topology,
      featureStrand(feature),
      path,
    );
    diagnostics.push(...converted.diagnostics);
    if (converted.location === null) {
      continue;
    }
    const raw = qualifiersAligned ? rawFeatures[index] : undefined;
    features.push(buildGenbankFeature(feature, raw, index, converted.location));
  }
  return features;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function genbankMetadata(text: string, parsed: BioParserParsedSequence): JsonObject {
  return {
    genbank: {
      format: "genbank",
      division: extractLocusDivision(text) ?? stringOrNull(parsed.gbDivision),
      definition: stringOrNull(parsed.definition),
      accession: stringOrNull(parsed.accession),
      version: stringOrNull(parsed.version),
      extraLines: stringArray(parsed.extraLines),
      comments: stringArray(parsed.comments),
    },
  };
}

function documentName(parsed: BioParserParsedSequence, options: GenbankParseOptions): string {
  return (
    options.name ?? (parsed.name !== undefined && parsed.name.length > 0 ? parsed.name : "Untitled")
  );
}

/** Topology and strandedness as the parsed record declares them. */
function recordShape(parsed: BioParserParsedSequence): {
  readonly topology: Topology;
  readonly strandedness: "single" | "double";
} {
  return {
    topology: parsed.circular === true ? "circular" : "linear",
    strandedness: parsed.isSingleStrandedDNA === true ? "single" : "double",
  };
}

/** Validate the assembled document, carrying the parse warnings on both paths. */
function validateRecord(
  document: unknown,
  diagnostics: Diagnostic[],
): CodecResult<MoleculeDocument> {
  const validated = parseMoleculeDocument(document);
  if (!validated.ok) {
    return fail([...diagnostics, ...validated.diagnostics]);
  }
  return succeed(validated.value, diagnostics);
}

function parseGenbankRecord(
  text: string,
  options: GenbankParseOptions,
): CodecResult<MoleculeDocument> {
  const diagnostics: Diagnostic[] = [...scanLocationSyntax(text)];
  const parsedResult = runLibraryParser(text);
  if (!parsedResult.ok) {
    return parsedResult;
  }
  const { parsed, messages } = parsedResult.value;
  diagnostics.push(...libraryMessageDiagnostics(messages));

  const moleculeIssue = moleculeFailure(parsed);
  if (moleculeIssue !== null) {
    return fail([moleculeIssue]);
  }
  const sequence = sequenceResidues(parsed);
  if (!sequence.ok) {
    return sequence;
  }
  const { rawSequence, residues } = sequence.value;
  if (residues !== rawSequence) {
    diagnostics.push(
      warning(
        "codec.genbank.normalized-case",
        "$.residues",
        "Uppercase conversion applied to match the core DNA alphabet",
      ),
    );
  }
  const lengthIssue = sequenceIssue(text, residues);
  if (lengthIssue !== null) {
    return fail([...diagnostics, lengthIssue]);
  }
  const boundIssues = scanFeatureLocationBounds(text, residues.length);
  if (boundIssues.length > 0) {
    return fail([...diagnostics, ...boundIssues]);
  }
  const { topology, strandedness } = recordShape(parsed);

  const rawFeatures = extractFeatureQualifiers(text);
  const libraryFeatures = parsed.features ?? [];
  const alignmentWarning = qualifierAlignmentWarning(rawFeatures, libraryFeatures);
  if (alignmentWarning !== null) {
    diagnostics.push(alignmentWarning);
  }
  const features = buildGenbankFeatures(
    libraryFeatures,
    rawFeatures,
    rawFeatures.length === libraryFeatures.length,
    residues.length,
    topology,
    diagnostics,
  );
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }

  return validateRecord(
    {
      schemaVersion: 1,
      documentId: options.documentId,
      revision: options.revision,
      name: documentName(parsed, options),
      molecule: "dna",
      topology,
      strandedness,
      residues,
      features,
      primers: [],
      translations: [],
      editMarkers: [],
      methylation: { dam: false, dcm: false, ecoki: false },
      metadata: genbankMetadata(text, parsed),
      provenance: [],
    },
    diagnostics,
  );
}

function buildNotes(
  feature: Feature,
  diagnostics: Diagnostic[],
  path: string,
): Record<string, (string | number)[]> {
  const groups = new Map<string, (string | number)[]>();
  let skippedLabel = false;
  for (const qualifier of feature.qualifiers) {
    if (qualifier.key === "color" || qualifier.key === "labelColor") {
      continue;
    }
    if (qualifier.key === "label" && !skippedLabel && qualifier.value === feature.name) {
      skippedLabel = true;
      continue;
    }
    const values = groups.get(qualifier.key);
    if (values === undefined) {
      groups.set(qualifier.key, [qualifier.value]);
    } else {
      values.push(qualifier.value);
    }
  }
  const metadata = asRecord(feature.metadata["genbank"]);
  const hasLabel = metadata?.["hasLabel"] === true;
  if (!hasLabel) {
    diagnostics.push(
      warning(
        "codec.genbank.label-added",
        path,
        `Feature ${JSON.stringify(feature.name)} had no /label qualifier; GenBank export writes the display name as /label`,
      ),
    );
  }
  return Object.fromEntries(groups);
}

function readLabelColor(feature: Feature): string | null {
  const metadata = asRecord(feature.metadata["genbank"]);
  return typeof metadata?.["labelColor"] === "string" ? metadata["labelColor"] : null;
}

interface WriterFeatures {
  readonly features: BioParserFeatureForWrite[];
  /** Set when a feature has no segments; the caller returns it alone. */
  readonly failure: Diagnostic | null;
}

/** Convert one feature to the pinned writer's shape. */
function buildWriterFeature(
  feature: Feature,
  locations: { readonly start: number; readonly end: number }[],
  first: { readonly start: number; readonly end: number },
  last: { readonly start: number; readonly end: number },
  path: string,
  diagnostics: Diagnostic[],
): BioParserFeatureForWrite {
  const converted: BioParserFeatureForWrite = {
    type: feature.type,
    name: feature.name,
    strand: feature.strand === "reverse" ? -1 : 1,
    start: first.start,
    end: last.end,
    notes: buildNotes(feature, diagnostics, path),
  };
  if (locations.length > 1) {
    converted.locations = locations;
  }
  if (feature.color !== null) {
    converted.color = feature.color;
  }
  const labelColor = readLabelColor(feature);
  if (labelColor !== null) {
    converted.labelColor = labelColor;
  }
  return converted;
}

function writerFeatures(document: MoleculeDocument, diagnostics: Diagnostic[]): WriterFeatures {
  const features: BioParserFeatureForWrite[] = [];
  for (const [index, feature] of document.features.entries()) {
    const path = `$.features[${String(index)}]`;
    const locations = diskOrderForStrand(feature.location.segments, feature.strand).map(
      (segment) => ({ start: segment.start, end: segment.end - 1 }),
    );
    const first = locations[0];
    const last = locations[locations.length - 1];
    if (first === undefined || last === undefined) {
      return {
        features: [],
        failure: diagnostic("codec.genbank.empty-location", path, "Feature has no segments"),
      };
    }
    features.push(buildWriterFeature(feature, locations, first, last, path, diagnostics));
  }
  return { features, failure: null };
}

/** The pinned writer input; metadata fields are omitted when absent or empty. */
function writerInput(
  document: MoleculeDocument,
  metadata: GenbankMetadata,
  features: BioParserFeatureForWrite[],
): Parameters<typeof jsonToGenbank>[0] {
  return {
    name: document.name,
    sequence: document.residues,
    circular: document.topology === "circular",
    isDNA: true,
    doubleStranded: document.strandedness === "double",
    sequenceTypeFromLocus: document.strandedness === "single" ? "ss-DNA" : "DNA",
    ...(metadata.division === null ? {} : { gbDivision: metadata.division }),
    ...(metadata.definition === null ? {} : { definition: metadata.definition }),
    ...(metadata.accession === null ? {} : { accession: metadata.accession }),
    ...(metadata.version === null ? {} : { version: metadata.version }),
    ...(metadata.extraLines.length === 0 ? {} : { extraLines: [...metadata.extraLines] }),
    ...(metadata.comments.length === 0 ? {} : { comments: [...metadata.comments] }),
    features,
  };
}

/**
 * Restore the GenBank keyword column on the lines the pinned writer mis-pads.
 *
 * A flat-file keyword occupies columns 1-12, so its data starts at column 13.
 * The pinned writer emits `ACCESSION  value` and `VERSION  value` with two
 * spaces, which puts the value in column 12; Biopython's column-driven parser
 * then drops the accession. Only those two keywords are rewritten, and only
 * their padding, so the values and every other line keep the writer's bytes.
 */
function padAccessionKeywords(text: string): string {
  return text.replace(/^(ACCESSION|VERSION) +(?=\S)/gmu, (_match, keyword: string) =>
    keyword.padEnd(12, " "),
  );
}

export function writeGenbank(document: MoleculeDocument): CodecResult<string> {
  const diagnostics: Diagnostic[] = [];
  const validated = parseMoleculeDocument(document);
  if (!validated.ok) {
    return fail(validated.diagnostics);
  }
  const doc = validated.value;
  if (doc.molecule !== "dna") {
    return fail([
      diagnostic(
        "codec.genbank.molecule-unsupported",
        "$.molecule",
        `GenBank writing supports DNA only, received ${doc.molecule}`,
      ),
    ]);
  }
  const converted = writerFeatures(doc, diagnostics);
  if (converted.failure !== null) {
    return fail([converted.failure]);
  }
  const written = jsonToGenbank(
    writerInput(doc, readGenbankMetadata(doc.metadata), converted.features),
    { reformatSeqName: true },
  );
  if (written === false) {
    return fail([
      diagnostic(
        "codec.genbank.write-failed",
        "$",
        "The pinned GenBank writer rejected the document",
      ),
    ]);
  }
  return succeed(padAccessionKeywords(written), diagnostics);
}
