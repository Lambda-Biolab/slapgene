/**
 * EMBL flat-file reader and writer.
 *
 * Header fields (`ID`, `AC`, `SV`, `DE`, `OS`), the feature table (`FT`) and
 * the sequence (`SQ`) are parsed. Feature locations support single ranges,
 * `join(...)`, `complement(...)` and `order(...)`; every location is converted
 * through the same half-open layer as GenBank (`classifyLocation`, with origin
 * wraps canonicalised to `[start, length)` then `[0, end)`). Qualifiers are
 * stored and re-emitted in document order, including repeated keys.
 *
 * Unknown header lines are preserved verbatim in `metadata.embl.extraLines`
 * and re-emitted. The writer regenerates the ID/FT/SQ layout, so a save is
 * semantically equal on the next read rather than byte-identical.
 */
import {
  DNA_IUPAC_ALPHABET,
  PROTEIN_IUPAC_ALPHABET,
  RNA_IUPAC_ALPHABET,
  parseMoleculeDocument,
  type Diagnostic,
  type Feature,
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
import { flatFileOmissionDiagnostics } from "./omissions.js";

export interface EmblParseOptions {
  readonly documentId: string;
  readonly revision: number;
  readonly name?: string;
}

const ALPHABETS = Object.freeze({
  dna: DNA_IUPAC_ALPHABET,
  rna: RNA_IUPAC_ALPHABET,
  protein: PROTEIN_IUPAC_ALPHABET,
});

interface EmblMetadata {
  readonly id: string;
  readonly accession: string | null;
  readonly version: string;
  readonly definition: string | null;
  readonly organism: string | null;
  readonly division: string;
  readonly extraLines: readonly string[];
}

interface ParsedFeature {
  readonly type: string;
  readonly locationText: string;
  readonly qualifiers: readonly Qualifier[];
  readonly path: string;
}

function contentAfterCode(line: string): string {
  return line.slice(2).replace(/^\s+/u, "");
}

function appendText(current: string, addition: string): string {
  const next = addition.trim();
  if (next.length === 0) {
    return current;
  }
  return current.length === 0 ? next : `${current} ${next}`;
}

interface IdLine {
  readonly id: string;
  readonly version: string | null;
  readonly topology: Topology;
  readonly molecule: "dna" | "rna" | "protein";
  readonly strandedness: "single" | "double";
  readonly division: string | null;
  readonly length: number | null;
}

function versionOf(parts: readonly string[]): string | null {
  let version: string | null = null;
  for (const part of parts) {
    const match = /^SV\s+(\S+)/iu.exec(part);
    if (match?.[1] !== undefined) {
      version = match[1];
    }
  }
  return version;
}

function topologyOf(content: string): Topology {
  return /(?:^|\s|;)circular(?:$|\s|;)/iu.test(content) ? "circular" : "linear";
}

function moleculeOf(content: string): "dna" | "rna" | "protein" {
  return /protein/iu.test(content) ? "protein" : /\b\S*rna\b/iu.test(content) ? "rna" : "dna";
}

function strandednessOf(content: string): "single" | "double" {
  return /(?:\b|-)ss-(?:DNA|RNA)\b/iu.test(content) || /single[- ]stranded/iu.test(content)
    ? "single"
    : "double";
}

function divisionOf(parts: readonly string[]): string | null {
  return parts.length >= 6 ? (parts[5] ?? null) : null;
}

function lengthOf(content: string): number | null {
  const match = /(\d+)\s+BP\b/iu.exec(content);
  return match?.[1] === undefined ? null : Number(match[1]);
}

function parseIdLine(content: string): IdLine {
  const parts = content.split(";").map((part) => part.trim());
  return {
    id: parts[0] ?? "",
    version: versionOf(parts),
    topology: topologyOf(content),
    molecule: moleculeOf(content),
    strandedness: strandednessOf(content),
    division: divisionOf(parts),
    length: lengthOf(content),
  };
}

interface PendingQualifier {
  readonly key: string;
  readonly value: string;
  readonly quoted: boolean;
  readonly closed: boolean;
}

interface CurrentFeature {
  readonly type: string;
  readonly locationParts: string[];
  readonly qualifiers: Qualifier[];
  readonly path: string;
}

/** Mutable state of the single-pass EMBL header/feature/sequence scan. */
interface HeaderState {
  idLine: IdLine | null;
  accession: string | null;
  version: string | null;
  definition: string;
  organism: string;
  extraLines: string[];
  features: ParsedFeature[];
  sequenceParts: string[];
  statedLength: number | null;
  inSequence: boolean;
  currentFeature: CurrentFeature | null;
  pendingQualifier: PendingQualifier | null;
  mode: "none" | "location" | "qualifier";
  qualifierOpen: boolean;
}

/** Lines whose content is structural noise for this reader. */
const SKIPPED_CODES = new Set(["XX", "FH"]);
const FEATURE_LINE = /^(\S+)\s+(.+)$/u;
const FEATURE_WITH_LOCATION = /^[A-Za-z][\w-]*\s+(?:complement|join|order|<?\d)/u;

function createHeaderState(): HeaderState {
  return {
    idLine: null,
    accession: null,
    version: null,
    definition: "",
    organism: "",
    extraLines: [],
    features: [],
    sequenceParts: [],
    statedLength: null,
    inSequence: false,
    currentFeature: null,
    pendingQualifier: null,
    mode: "none",
    qualifierOpen: false,
  };
}

function finishQualifier(state: HeaderState): void {
  const pending = state.pendingQualifier;
  if (pending !== null && state.currentFeature !== null) {
    state.currentFeature.qualifiers.push({
      key: pending.key,
      value: pending.quoted ? pending.value.replaceAll('""', '"') : pending.value,
    });
    state.pendingQualifier = null;
  }
  state.qualifierOpen = false;
}

function finishFeature(state: HeaderState): void {
  if (state.currentFeature === null) {
    state.pendingQualifier = null;
    state.qualifierOpen = false;
    return;
  }
  if (state.pendingQualifier !== null) {
    finishQualifier(state);
  }
  state.features.push({
    type: state.currentFeature.type,
    locationText: state.currentFeature.locationParts.join(" ").trim(),
    qualifiers: state.currentFeature.qualifiers,
    path: state.currentFeature.path,
  });
  state.currentFeature = null;
  state.mode = "none";
  state.qualifierOpen = false;
}

function startFeature(state: HeaderState, content: string, diagnostics: Diagnostic[]): void {
  finishFeature(state);
  const match = FEATURE_LINE.exec(content);
  if (match?.[1] === undefined || match[2] === undefined) {
    diagnostics.push(
      diagnostic(
        "codec.embl.feature-malformed",
        "$.features",
        `Feature line has no location: ${JSON.stringify(content)}`,
      ),
    );
    return;
  }
  state.currentFeature = {
    type: match[1],
    locationParts: [match[2]],
    qualifiers: [],
    path: `$.features[${String(state.features.length)}]`,
  };
  state.mode = "location";
}

function appendQualifier(state: HeaderState, content: string, diagnostics: Diagnostic[]): void {
  if (state.currentFeature === null) {
    diagnostics.push(
      diagnostic(
        "codec.embl.qualifier-without-feature",
        "$.features",
        "A feature qualifier appears before any feature key",
      ),
    );
    return;
  }
  finishQualifier(state);
  const body = content.replace(/^\//u, "");
  const equals = body.indexOf("=");
  if (equals < 0) {
    state.pendingQualifier = { key: body.trim(), value: "", quoted: false, closed: true };
  } else {
    const key = body.slice(0, equals).trim();
    const raw = body.slice(equals + 1).trim();
    if (raw.startsWith('"')) {
      let inner = raw.slice(1);
      const closed = inner.endsWith('"');
      if (closed) {
        inner = inner.slice(0, -1);
      }
      state.pendingQualifier = { key, value: inner, quoted: true, closed };
    } else {
      state.pendingQualifier = { key, value: raw, quoted: false, closed: true };
    }
  }
  state.mode = "qualifier";
  state.qualifierOpen = state.pendingQualifier.quoted && !state.pendingQualifier.closed;
}

function appendContinuation(state: HeaderState, content: string): void {
  const text = content.trim();
  if (text.length === 0) {
    return;
  }
  const pending = state.pendingQualifier;
  if (state.mode === "qualifier" && pending !== null) {
    if (pending.quoted && !pending.closed) {
      const closed = text.endsWith('"');
      const value = closed ? text.slice(0, -1) : text;
      state.pendingQualifier = {
        ...pending,
        value: `${pending.value}${value}`,
        closed,
      };
      state.qualifierOpen = !closed;
      return;
    }
    state.pendingQualifier = { ...pending, value: `${pending.value}${text}` };
    return;
  }
  if (state.mode === "location" && state.currentFeature !== null) {
    state.currentFeature.locationParts.push(text);
  }
}

/** A non-FT line that is neither a feature nor a qualifier starts a feature. */
function handleFeatureLine(state: HeaderState, content: string, diagnostics: Diagnostic[]): void {
  if (content.startsWith("/")) {
    if (state.pendingQualifier !== null) {
      finishQualifier(state);
    }
    appendQualifier(state, content, diagnostics);
    return;
  }
  const startsFeature =
    state.mode === "qualifier"
      ? !state.qualifierOpen && FEATURE_WITH_LOCATION.test(content)
      : FEATURE_LINE.test(content);
  if (startsFeature) {
    startFeature(state, content, diagnostics);
  } else {
    appendContinuation(state, content);
  }
}

function startSequence(state: HeaderState, content: string): void {
  finishFeature(state);
  const match = /(\d+)\s+BP/iu.exec(content);
  if (match?.[1] !== undefined) {
    state.statedLength = Number(match[1]);
  }
  state.inSequence = true;
}

function recordExtraLine(state: HeaderState, line: string): void {
  if (line.trim().length > 0) {
    state.extraLines.push(line.replace(/\r$/u, ""));
  }
}

function accessionOf(line: string): string | null {
  const value = contentAfterCode(line).replace(/;$/u, "").trim();
  return value.length === 0 ? null : value;
}

function handleHeaderLine(state: HeaderState, line: string, diagnostics: Diagnostic[]): void {
  if (state.inSequence) {
    state.sequenceParts.push(line.replace(/[^A-Za-z]/gu, ""));
    return;
  }
  const code = line.slice(0, 2);
  if (SKIPPED_CODES.has(code)) {
    return;
  }
  switch (code) {
    case "ID": {
      state.idLine = parseIdLine(contentAfterCode(line));
      return;
    }
    case "AC": {
      state.accession = accessionOf(line);
      return;
    }
    case "SV": {
      state.version = contentAfterCode(line).replace(/;$/u, "").trim();
      return;
    }
    case "DE": {
      state.definition = appendText(state.definition, contentAfterCode(line));
      return;
    }
    case "OS": {
      state.organism = appendText(state.organism, contentAfterCode(line));
      return;
    }
    case "FT": {
      handleFeatureLine(state, contentAfterCode(line), diagnostics);
      return;
    }
    case "SQ": {
      startSequence(state, contentAfterCode(line));
      return;
    }
    default: {
      recordExtraLine(state, line);
    }
  }
}

function collectHeader(
  state: HeaderState,
  lines: readonly string[],
  diagnostics: Diagnostic[],
): void {
  for (const line of lines) {
    if (line.slice(0, 2) === "//") {
      finishFeature(state);
      return;
    }
    handleHeaderLine(state, line, diagnostics);
  }
  finishFeature(state);
}

function buildHeaderResult(
  state: HeaderState,
  diagnostics: Diagnostic[],
): {
  metadata: EmblMetadata | null;
  idInfo: IdLine | null;
  features: ParsedFeature[];
  sequence: string;
  statedLength: number | null;
  diagnostics: Diagnostic[];
} {
  const idLine = state.idLine;
  if (idLine === null) {
    diagnostics.push(diagnostic("codec.embl.missing-id", "$", "EMBL record has no ID line"));
    return {
      metadata: null,
      idInfo: null,
      features: state.features,
      sequence: state.sequenceParts.join(""),
      statedLength: state.statedLength,
      diagnostics,
    };
  }
  if (!state.inSequence) {
    diagnostics.push(
      diagnostic("codec.embl.missing-sequence", "$", "EMBL record has no SQ section"),
    );
  }
  return {
    metadata: {
      id: idLine.id,
      accession: state.accession,
      version: state.version ?? idLine.version ?? "1",
      definition: state.definition.length === 0 ? null : state.definition,
      organism: state.organism.length === 0 ? null : state.organism,
      division: idLine.division ?? "UNC",
      extraLines: state.extraLines,
    },
    idInfo: idLine,
    features: state.features,
    sequence: state.sequenceParts.join(""),
    statedLength: state.statedLength ?? idLine.length,
    diagnostics,
  };
}

function parseHeader(lines: readonly string[]): ReturnType<typeof buildHeaderResult> {
  const diagnostics: Diagnostic[] = [];
  const state = createHeaderState();
  collectHeader(state, lines, diagnostics);
  return buildHeaderResult(state, diagnostics);
}

function splitArgs(text: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
    } else if (character === "," && depth === 0) {
      args.push(text.slice(start, index));
      start = index + 1;
    }
  }
  args.push(text.slice(start));
  return args.map((arg) => arg.trim()).filter((arg) => arg.length > 0);
}

interface LocationResult {
  readonly segments: FeatureSegment[];
  readonly strand: Strand;
}

function malformedLocation(path: string, text: string): Diagnostic[] {
  return [diagnostic("codec.embl.location-malformed", path, `Malformed ${text}`)];
}

/** Inner text of a `name(...)` wrapper, or null when the parentheses are broken. */
function wrappedInner(text: string): string | null {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");
  return close <= open ? null : text.slice(open + 1, close);
}

function parseComplementNode(
  text: string,
  path: string,
  diagnostics: Diagnostic[],
): LocationResult | null {
  const inner = wrappedInner(text);
  if (inner === null) {
    diagnostics.push(...malformedLocation(path, text));
    return null;
  }
  const parsed = parseLocationNode(inner, path, diagnostics);
  if (parsed === null) {
    return null;
  }
  return {
    segments: parsed.segments,
    strand: parsed.strand === "reverse" ? "forward" : "reverse",
  };
}

function parseJoinedNode(
  text: string,
  path: string,
  diagnostics: Diagnostic[],
  ordered: boolean,
): LocationResult | null {
  if (ordered) {
    diagnostics.push(
      warning(
        "codec.embl.order-location",
        path,
        "order(...) is treated as a joined location because the core span model has no order marker",
      ),
    );
  }
  const inner = wrappedInner(text);
  if (inner === null) {
    diagnostics.push(...malformedLocation(path, text));
    return null;
  }
  const results: LocationResult[] = [];
  for (const arg of splitArgs(inner)) {
    const result = parseLocationNode(arg, path, diagnostics);
    if (result !== null) {
      results.push(result);
    }
  }
  if (results.length === 0) {
    return null;
  }
  const strands = new Set(results.map((result) => result.strand));
  if (strands.size > 1) {
    diagnostics.push(
      diagnostic(
        "codec.embl.mixed-strand-location",
        path,
        "A joined location mixes forward and reverse strand segments",
      ),
    );
    return null;
  }
  return {
    segments: results.flatMap((result) => result.segments),
    strand: results[0]?.strand ?? "forward",
  };
}

function parseRangeNode(
  text: string,
  path: string,
  diagnostics: Diagnostic[],
): LocationResult | null {
  if (/[<>]/u.test(text)) {
    diagnostics.push(
      warning(
        "codec.embl.location-partial",
        path,
        `Location ${JSON.stringify(text)} uses a partial-position marker the core span model cannot express; the numeric span is used`,
      ),
    );
  }
  const partialText = text.replace(/[<>]/gu, "");
  const range = /^(\d+)(?:\.\.(\d+))?$/u.exec(partialText);
  if (range?.[1] === undefined) {
    diagnostics.push(
      diagnostic(
        "codec.embl.location-unsupported",
        path,
        `Location ${JSON.stringify(text)} is not a single range, join, or complement`,
      ),
    );
    return null;
  }
  const start = Number(range[1]);
  const end = range[2] === undefined ? start : Number(range[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
    diagnostics.push(
      diagnostic(
        "codec.embl.location-malformed",
        path,
        `Location ${JSON.stringify(text)} is not a positive inclusive range`,
      ),
    );
    return null;
  }
  return { segments: [{ start: start - 1, end }], strand: "forward" };
}

function parseLocationNode(
  raw: string,
  path: string,
  diagnostics: Diagnostic[],
): LocationResult | null {
  const text = raw.trim();
  if (/^complement\s*\(/iu.test(text)) {
    return parseComplementNode(text, path, diagnostics);
  }
  const join = /^(join|order)\s*\(/iu.exec(text);
  if (join !== null) {
    return parseJoinedNode(text, path, diagnostics, (join[1] ?? "").toLowerCase() === "order");
  }
  return parseRangeNode(text, path, diagnostics);
}

/** True when any segment falls outside the molecule. */
function outsideMolecule(segments: readonly FeatureSegment[], length: number): boolean {
  return segments.some((segment) => segment.start < 0 || segment.end > length);
}

/**
 * Convert a parsed location to a core location.
 *
 * INSDC reads `complement(join(a,b))` as the complement of the parts joined in
 * the listed order, so a reverse-strand location's part list is the reverse of
 * the feature's biological 5'->3' order. The core stores segments in biological
 * order, so the list is reversed here for every reverse-strand location,
 * origin wrap included. The parsed order must not be canonicalised first: two
 * wrap part orders denote two different molecules and only the parsed order
 * says which one the file carries.
 */
function convertLocation(
  text: string,
  length: number,
  topology: Topology,
  path: string,
  diagnostics: Diagnostic[],
): Feature["location"] | null {
  const parsed = parseLocationNode(text, path, diagnostics);
  if (parsed === null) {
    return null;
  }
  if (outsideMolecule(parsed.segments, length)) {
    diagnostics.push(
      diagnostic(
        "codec.embl.location-out-of-bounds",
        path,
        `Location ${text} is outside the ${String(length)} residue molecule`,
      ),
    );
    return null;
  }
  const segments = parsed.strand === "reverse" ? [...parsed.segments].reverse() : parsed.segments;
  const classified = classifyLocation(segments, topology, length, path);
  diagnostics.push(...classified.diagnostics);
  return classified.location;
}

function featureName(type: string, qualifiers: readonly Qualifier[]): string {
  const preferred = new Set(["label", "gene", "product", "note"]);
  for (const qualifier of qualifiers) {
    if (
      preferred.has(qualifier.key) &&
      qualifier.value.length > 0 &&
      qualifier.value.length <= 1024
    ) {
      return qualifier.value;
    }
  }
  return type;
}

/** The file-level refusals that must precede any header parsing. */
function recordTerminatorFailure(text: string): Diagnostic[] | null {
  if (text.length === 0) {
    return [diagnostic("codec.embl.empty-file", "$", "File is empty")];
  }
  const terminators = text.split(/\r\n|\r|\n/u).filter((line) => line.trim() === "//").length;
  if (terminators === 0) {
    return [diagnostic("codec.embl.missing-terminator", "$", "EMBL record has no // terminator")];
  }
  if (terminators > 1) {
    return [
      diagnostic(
        "codec.embl.multiple-records",
        "$",
        `EMBL record chunk contains ${String(terminators)} terminators`,
      ),
    ];
  }
  return null;
}

interface RecordContext {
  readonly metadata: EmblMetadata;
  readonly idLine: IdLine;
  readonly features: readonly ParsedFeature[];
  readonly sequence: string;
  readonly statedLength: number | null;
  readonly diagnostics: Diagnostic[];
}

/** Parse the header and refuse a record that cannot describe a sequence. */
function validRecordContext(text: string): CodecResult<RecordContext> {
  const terminatorIssue = recordTerminatorFailure(text);
  if (terminatorIssue !== null) {
    return fail(terminatorIssue);
  }
  const header = parseHeader(text.split(/\r\n|\r|\n/u));
  const diagnostics = [...header.diagnostics];
  const metadata = header.metadata;
  const idLine = header.idInfo;
  if (metadata === null || idLine === null) {
    return fail(diagnostics);
  }
  if (metadata.id.length === 0) {
    return fail([
      ...diagnostics,
      diagnostic("codec.embl.missing-id", "$.id", "The ID line has an empty name"),
    ]);
  }
  if (idLine.molecule === "protein") {
    return fail([
      ...diagnostics,
      diagnostic(
        "codec.embl.protein-unsupported",
        "$.molecule",
        "Protein EMBL records are out of scope for the sequence codec",
      ),
    ]);
  }
  return succeed({
    metadata,
    idLine,
    features: header.features,
    sequence: header.sequence,
    statedLength: header.statedLength,
    diagnostics,
  });
}

function sequenceMolecule(molecule: "dna" | "rna" | "protein"): "dna" | "rna" {
  return molecule === "rna" ? "rna" : "dna";
}

/** The first residue-level refusal, or null when the sequence is readable. */
function residueFailure(
  statedLength: number | null,
  residues: string,
  molecule: "dna" | "rna",
): Diagnostic | null {
  if (statedLength !== null && statedLength !== residues.length) {
    return diagnostic(
      "codec.embl.length-mismatch",
      "$.residues",
      `Header states ${String(statedLength)} BP but the sequence has ${String(residues.length)} residues`,
    );
  }
  if (residues.length > FORMAT_LIMITS.maxResidues) {
    return diagnostic(
      "codec.embl.residues-too-long",
      "$.residues",
      `Sequence has ${String(residues.length)} residues; the limit is ${String(FORMAT_LIMITS.maxResidues)}`,
    );
  }
  const alphabet = ALPHABETS[molecule];
  const invalid = [...residues].find((residue) => !alphabet.includes(residue));
  if (invalid !== undefined) {
    return diagnostic(
      "codec.embl.invalid-residues",
      "$.residues",
      `Residue ${JSON.stringify(invalid)} is not in the ${molecule} IUPAC alphabet`,
    );
  }
  return null;
}

function buildFeatures(
  parsedFeatures: readonly ParsedFeature[],
  residueLength: number,
  topology: Topology,
  diagnostics: Diagnostic[],
): Feature[] {
  const features: Feature[] = [];
  for (const [index, parsed] of parsedFeatures.entries()) {
    const location = convertLocation(
      parsed.locationText,
      residueLength,
      topology,
      parsed.path,
      diagnostics,
    );
    if (location === null) {
      continue;
    }
    features.push({
      id: `embl:feature:${String(index + 1)}`,
      name: featureName(parsed.type, parsed.qualifiers),
      type: parsed.type,
      strand: parsedStrand(parsed.locationText),
      location,
      color: null,
      qualifiers: parsed.qualifiers,
      originNodeId: null,
      metadata: {},
    });
  }
  return features;
}

function buildDocument(
  context: RecordContext,
  options: EmblParseOptions,
  molecule: "dna" | "rna",
  residues: string,
  features: Feature[],
) {
  const { metadata, idLine } = context;
  const metadataJson: JsonObject = {
    embl: {
      id: metadata.id,
      accession: metadata.accession,
      version: metadata.version,
      definition: metadata.definition,
      organism: metadata.organism,
      division: metadata.division,
      extraLines: [...metadata.extraLines],
    },
  };
  return {
    schemaVersion: 1,
    documentId: options.documentId,
    revision: options.revision,
    name: options.name ?? metadata.id,
    molecule,
    topology: idLine.topology,
    strandedness: idLine.strandedness,
    residues,
    features,
    primers: [],
    translations: [],
    editMarkers: [],
    methylation: { dam: false, dcm: false, ecoki: false },
    metadata: metadataJson,
    provenance: [],
  };
}

function parseEmblRecord(text: string, options: EmblParseOptions): CodecResult<MoleculeDocument> {
  const context = validRecordContext(text);
  if (!context.ok) {
    return context;
  }
  const record = context.value;
  const { diagnostics } = record;
  const molecule = sequenceMolecule(record.idLine.molecule);
  const residues = record.sequence.toUpperCase();
  if (residues !== record.sequence) {
    diagnostics.push(
      warning(
        "codec.embl.normalized-case",
        "$.residues",
        "Uppercase conversion applied to match the core IUPAC alphabet",
      ),
    );
  }
  const residueIssue = residueFailure(record.statedLength, residues, molecule);
  if (residueIssue !== null) {
    return fail([...diagnostics, residueIssue]);
  }
  const features = buildFeatures(
    record.features,
    residues.length,
    record.idLine.topology,
    diagnostics,
  );
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }
  const validated = parseMoleculeDocument(
    buildDocument(record, options, molecule, residues, features),
  );
  if (!validated.ok) {
    return fail([...diagnostics, ...validated.diagnostics]);
  }
  return succeed(validated.value, diagnostics);
}

/**
 * Split a flat file into one chunk per `//`-terminated record. Trailing content
 * without a terminator becomes its own chunk so the record parser reports it
 * rather than dropping it. Exported so the molecule-document dispatcher
 * localises a bad record with the same boundaries.
 */
export function splitEmblRecords(text: string): string[] {
  const records: string[] = [];
  let current: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/u)) {
    current.push(line);
    if (line.trim() === "//") {
      records.push(current.join("\n"));
      current = [];
    }
  }
  if (current.some((line) => line.trim().length > 0)) {
    records.push(current.join("\n"));
  }
  return records;
}

function recordDocumentId(base: string, index: number, total: number): string {
  return total === 1 ? base : `${base}:${String(index + 1)}`;
}

export function parseEmblDocuments(
  text: string,
  options: EmblParseOptions,
): CodecResult<readonly MoleculeDocument[]> {
  if (text.length === 0) {
    return fail([diagnostic("codec.embl.empty-file", "$", "File is empty")]);
  }
  const byteLength = new TextEncoder().encode(text).length;
  if (byteLength > FORMAT_LIMITS.maxFileBytes) {
    return fail([
      diagnostic(
        "codec.embl.too-large",
        "$",
        `File is ${String(byteLength)} bytes; the limit is ${String(FORMAT_LIMITS.maxFileBytes)}`,
      ),
    ]);
  }
  // The flat-file sequence scanner treats control bytes as separators and would
  // silently shorten the molecule; a C0 control is not a biological residue.
  // eslint-disable-next-line no-control-regex -- the guard must match the C0 controls that are not residues
  const forbiddenControl = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.exec(text);
  if (forbiddenControl !== null) {
    return fail([
      diagnostic(
        "codec.embl.invalid-residues",
        "$.residues",
        `Record contains control character U+${(forbiddenControl[0].codePointAt(0) ?? 0).toString(16).padStart(4, "0").toUpperCase()}`,
      ),
    ]);
  }
  const chunks = splitEmblRecords(text);
  if (chunks.length === 0) {
    return fail([diagnostic("codec.embl.no-records", "$", "No EMBL record was found")]);
  }
  const documents: MoleculeDocument[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const [index, chunk] of chunks.entries()) {
    const recordOptions: EmblParseOptions =
      chunks.length === 1
        ? options
        : {
            documentId: recordDocumentId(options.documentId, index, chunks.length),
            revision: options.revision,
          };
    const parsed = parseEmblRecord(chunk, recordOptions);
    if (!parsed.ok) {
      return fail([...diagnostics, ...parsed.diagnostics]);
    }
    diagnostics.push(...parsed.diagnostics);
    documents.push(parsed.value);
  }
  return succeed(documents, diagnostics);
}

export function parseEmbl(text: string, options: EmblParseOptions): CodecResult<MoleculeDocument> {
  const parsed = parseEmblDocuments(text, options);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.value.length > 1) {
    return fail([
      diagnostic(
        "codec.embl.multiple-records",
        "$",
        `EMBL file contains ${String(parsed.value.length)} records; a MoleculeDocument holds one molecule. Use parseEmblDocuments for multi-record input`,
      ),
      ...parsed.diagnostics,
    ]);
  }
  const document = parsed.value[0];
  if (document === undefined) {
    return fail([diagnostic("codec.embl.no-records", "$", "No EMBL record was found")]);
  }
  return succeed(document, parsed.diagnostics);
}

function parsedStrand(locationText: string): Strand {
  return /complement\s*\(/iu.test(locationText) ? "reverse" : "forward";
}

function metadataEmbl(document: MoleculeDocument): Record<string, unknown> {
  const value = document.metadata["embl"];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

/**
 * The FT location for a feature.
 *
 * `complement(join(a,b))` is the complement of the parts joined in the listed
 * order, so a reverse-strand feature's file order is the reverse of its stored
 * biological order. That holds for an origin wrap too: the canonical
 * `[start, length)` + `[0, end)` core shape describes the same span on either
 * strand, and reversing it for a reverse feature is what keeps the mature
 * sequence unchanged.
 */
function locationText(feature: Feature): string {
  const segments = diskOrderForStrand(feature.location.segments, feature.strand);
  const parts = segments.map((segment) => `${String(segment.start + 1)}..${String(segment.end)}`);
  const base = parts.length === 1 ? (parts[0] ?? "") : `join(${parts.join(",")})`;
  return feature.strand === "reverse" ? `complement(${base})` : base;
}

function qualifierEscape(value: string): string {
  return value.replaceAll("\r", " ").replaceAll("\n", " ").replaceAll('"', '""');
}

function writeSequence(residues: string): string[] {
  const lines: string[] = [];
  const lower = residues.toLowerCase();
  const prefix = " ".repeat(5);
  for (let offset = 0; offset < lower.length; offset += 60) {
    const chunk = lower.slice(offset, offset + 60);
    const groups = chunk.match(/.{1,10}/gu)?.join(" ") ?? chunk;
    const end = Math.min(offset + 60, lower.length);
    const endText = String(end);
    const padding = " ".repeat(Math.max(1, 80 - prefix.length - groups.length - endText.length));
    lines.push(`${prefix}${groups}${padding}${endText}`);
  }
  return lines;
}

/** Feature fields EMBL cannot represent. */
function featureMetadataOmissions(document: MoleculeDocument): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const [index, feature] of document.features.entries()) {
    if (feature.color !== null) {
      diagnostics.push(
        warning(
          "codec.embl.feature-color-omitted",
          `$.features[${String(index)}].color`,
          "EMBL has no feature color field; the color is omitted",
        ),
      );
    }
    if (Object.keys(feature.metadata).length > 0) {
      diagnostics.push(
        warning(
          "codec.embl.feature-metadata-omitted",
          `$.features[${String(index)}].metadata`,
          "EMBL has no per-feature metadata field; the metadata is omitted",
        ),
      );
    }
  }
  return diagnostics;
}

interface HeaderFields {
  readonly id: string;
  readonly version: string;
  readonly division: string;
  readonly accession: string | null;
  readonly definition: string | null;
  readonly organism: string | null;
  readonly extraLines: readonly string[];
  /** True when a stored field carried a line break that had to be replaced. */
  readonly sanitized: boolean;
}

/** Non-empty string metadata value, or null. */
function nonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function cleanOptional(value: string | null, clean: (value: string) => string): string | null {
  return value === null ? null : clean(value);
}

function buildHeaderFields(
  document: MoleculeDocument,
  metadata: Record<string, unknown>,
): HeaderFields {
  let sanitizedField = false;
  const clean = (value: string): string => {
    const cleaned = value.replace(/[\r\n]+/gu, " ");
    if (cleaned !== value) {
      sanitizedField = true;
    }
    return cleaned;
  };
  const id = clean(nonEmptyString(metadata["id"]) ?? document.name.replace(/\s+/gu, "_"));
  const version = clean(nonEmptyString(metadata["version"]) ?? "1");
  const division = clean(nonEmptyString(metadata["division"]) ?? "UNC");
  const accessionValue = nonEmptyString(metadata["accession"]);
  const definitionValue =
    typeof metadata["definition"] === "string" ? metadata["definition"] : null;
  const organismValue = typeof metadata["organism"] === "string" ? metadata["organism"] : null;
  const extraLines = Array.isArray(metadata["extraLines"])
    ? metadata["extraLines"]
        .filter((line): line is string => typeof line === "string")
        .map((line) => clean(line))
    : [];
  return {
    id: id.length === 0 ? "unnamed" : id,
    version,
    division,
    accession: cleanOptional(accessionValue, clean),
    definition: cleanOptional(definitionValue, clean),
    organism: cleanOptional(organismValue, clean),
    extraLines,
    sanitized: sanitizedField,
  };
}

function moleculeTokenOf(document: MoleculeDocument): string {
  return document.molecule === "rna"
    ? document.strandedness === "single"
      ? "ss-RNA"
      : "RNA"
    : document.strandedness === "single"
      ? "ss-DNA"
      : "DNA";
}

function headerLines(document: MoleculeDocument, fields: HeaderFields): string[] {
  const lines: string[] = [];
  const idVersion = /(\d+)$/u.exec(fields.version)?.[1] ?? fields.version;
  lines.push(
    `ID   ${fields.id}; SV ${idVersion}; ${document.topology}; ${moleculeTokenOf(document)}; STD; ${fields.division}; ${String(document.residues.length)} BP.`,
  );
  if (fields.accession !== null) {
    lines.push(`AC   ${fields.accession};`);
  }
  if (fields.version.includes(".")) {
    lines.push(`SV   ${fields.version}`);
  }
  if (fields.definition !== null) {
    lines.push(`DE   ${fields.definition}`);
  }
  if (fields.organism !== null) {
    lines.push(`OS   ${fields.organism}`);
  }
  for (const line of fields.extraLines) {
    if (line.trim().length > 0) {
      lines.push(line.replace(/\r$/u, ""));
    }
  }
  return lines;
}

function renderQualifier(qualifier: Qualifier): string {
  return qualifier.value.length === 0
    ? `/${qualifier.key}`
    : `/${qualifier.key}="${qualifierEscape(qualifier.value)}"`;
}

function featureLines(document: MoleculeDocument, diagnostics: Diagnostic[]): string[] {
  const lines: string[] = [];
  for (const [index, feature] of document.features.entries()) {
    const path = `$.features[${String(index)}]`;
    lines.push(`FT   ${feature.type.padEnd(16, " ")}${locationText(feature)}`);
    for (const qualifier of feature.qualifiers) {
      if (qualifier.key.length === 0) {
        diagnostics.push(
          diagnostic(
            "codec.embl.qualifier-invalid",
            `${path}.qualifiers`,
            "A qualifier has an empty key",
          ),
        );
        continue;
      }
      lines.push(`FT${" ".repeat(19)}${renderQualifier(qualifier)}`);
    }
  }
  return lines;
}

export function writeEmbl(document: MoleculeDocument): CodecResult<string> {
  const diagnostics: Diagnostic[] = [];
  const validated = parseMoleculeDocument(document);
  if (!validated.ok) {
    return fail(validated.diagnostics);
  }
  const doc = validated.value;
  if (doc.molecule === "protein") {
    return fail([
      diagnostic(
        "codec.embl.protein-unsupported",
        "$.molecule",
        "Protein EMBL writing is out of scope for the sequence codec",
      ),
    ]);
  }
  diagnostics.push(
    ...flatFileOmissionDiagnostics(doc, {
      codePrefix: "codec.embl",
      metadataKey: "embl",
      featuresPreserved: true,
    }),
    ...featureMetadataOmissions(doc),
  );
  const fields = buildHeaderFields(doc, metadataEmbl(doc));
  if (fields.sanitized) {
    diagnostics.push(
      warning(
        "codec.embl.header-sanitized",
        "$.metadata.embl",
        "Line breaks in stored EMBL header fields were replaced so they cannot inject lines",
      ),
    );
  }

  const lines = headerLines(doc, fields);
  lines.push("XX");
  if (doc.features.length > 0) {
    lines.push("FH   Key             Location/Qualifiers");
    lines.push("FH");
  }
  lines.push(...featureLines(doc, diagnostics));
  if (diagnostics.some((entry) => entry.severity === "error")) {
    return fail(diagnostics);
  }
  lines.push(`SQ   Sequence ${String(doc.residues.length)} BP;`);
  lines.push(...writeSequence(doc.residues));
  lines.push("//");
  return succeed(`${lines.join("\n")}\n`, diagnostics);
}

export function writeEmblDocuments(documents: readonly MoleculeDocument[]): CodecResult<string> {
  if (documents.length === 0) {
    return fail([diagnostic("codec.embl.no-records", "$", "No document was supplied to write")]);
  }
  const diagnostics: Diagnostic[] = [];
  const chunks: string[] = [];
  for (const [index, document] of documents.entries()) {
    const written = writeEmbl(document);
    if (!written.ok) {
      return fail([
        diagnostic(
          "codec.embl.record-write-failed",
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
