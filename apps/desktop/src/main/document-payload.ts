/**
 * Main-process payload validation. The preload bridge is typed, but a typed
 * contract is not a runtime guarantee: every IPC payload is untrusted input and
 * is re-validated here before it reaches the document service.
 *
 * Payload objects are strict: unknown keys are refused so a renderer cannot
 * smuggle a `path` (or any future privileged field) into a document request.
 */
import {
  checkJsonResourceBounds,
  DOCUMENT_LIMITS,
  GEL_LIMITS,
  parseGelDocument,
  parseHistoryGraph,
  parseMoleculeDocument,
  parseSaveRequest,
  SCHEMA_VERSION,
  type Diagnostic,
  type Feature,
  type GelLane,
  type HistoryGraph,
  type JsonObject,
  type MoleculeDocument,
  type MoleculeType,
  type Primer,
  type ProvenanceRecord,
  type Translation,
} from "@slapgene/core";
import { diagnostic } from "@slapgene/formats";
import { isAbsolute } from "node:path";

import type {
  BatchCollisionPolicy,
  BatchPlanPayload,
  CollectionIdPayload,
  CreateDocumentPayload,
  CreateGelDocumentPayload,
  DocumentExportPayload,
  DroppedFilePayload,
  DocumentHybridizationPayload,
  DocumentIdPayload,
  DocumentSavePayload,
  FeatureExportWritePayload,
  HistoryTrimPlanPayload,
  ImportFeaturesPayload,
  OpenRecordsPayload,
  PrimerExportWritePayload,
  RecentIdPayload,
  RecoveryIdPayload,
  RegisterRecoveredAncestorPayload,
  SaveGelDocumentPayload,
  SaveSelectedHistoryTrimPayload,
} from "../shared/ipc";
import {
  DROPPED_FILE_PATH_CHARACTER_LIMIT,
  FEATURE_EXPORT_FILE_NAME_CHARACTER_LIMIT,
  FEATURE_EXPORT_TEXT_CHARACTER_LIMIT,
  isDocumentFormatId,
  PRIMER_EXPORT_FILE_NAME_CHARACTER_LIMIT,
  PRIMER_EXPORT_TEXT_CHARACTER_LIMIT,
  readHybridizationPolicy,
} from "../shared/ipc";

export type PayloadResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string; readonly diagnostics: readonly Diagnostic[] };

function invalid(message: string, diagnostics: readonly Diagnostic[] = []): PayloadResult<never> {
  return { ok: false, message, diagnostics };
}

type PayloadFailure = Extract<PayloadResult<never>, { readonly ok: false }>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return (
    own.length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

/** Opaque tokens are single non-whitespace runs, like core stable IDs. */
function parseToken(value: unknown, field: string): PayloadResult<string> {
  if (typeof value !== "string" || value.length === 0 || value.length > 256) {
    return invalid(`${field} must be a 1-256 character opaque token`);
  }
  if (/\s/u.test(value)) {
    return invalid(`${field} must not contain whitespace`);
  }
  return { ok: true, value };
}

export function parseSavePayload(input: unknown): PayloadResult<DocumentSavePayload> {
  if (!isPlainRecord(input)) return invalid("save payload must be an object");
  if (!hasExactKeys(input, ["documentId", "document", "history"])) {
    return invalid("save payload must contain exactly documentId, document and history");
  }
  const documentId = parseToken(input["documentId"], "documentId");
  if (!documentId.ok) return documentId;

  if (input["history"] !== null && !isPlainRecord(input["history"])) {
    return invalid("history must be a HistoryGraph or null");
  }

  const parsedDocument = parseMoleculeDocument(input["document"]);
  if (!parsedDocument.ok) {
    return invalid("document failed canonical validation", parsedDocument.diagnostics);
  }
  // `documentId` is the main-process session token; `document.documentId` is
  // the canonical document identity. They are different identities: the token
  // is fresh per open, while a project-loaded document keeps the id stored in
  // the container. The service verifies the pairing against the session, which
  // is the only place that knows both, so the payload layer must not require
  // them to be equal.

  let history: HistoryGraph | null = null;
  if (input["history"] !== null) {
    const parsedHistory = parseHistoryGraph(input["history"]);
    if (!parsedHistory.ok) {
      return invalid("history failed canonical validation", parsedHistory.diagnostics);
    }
    history = parsedHistory.value;
  }

  // The repository port's request contract also enforces baseRevision,
  // History ownership and History current-revision consistency.
  const request = parseSaveRequest({
    schemaVersion: SCHEMA_VERSION,
    baseRevision: parsedDocument.value.revision,
    document: parsedDocument.value,
    history,
  });
  if (!request.ok) {
    return invalid("save request failed canonical validation", request.diagnostics);
  }

  return {
    ok: true,
    value: {
      documentId: documentId.value,
      document: parsedDocument.value satisfies MoleculeDocument,
      history,
    },
  };
}

/**
 * Validate one recovered ancestor registration. The payload carries only the
 * independent document and its v2 History; both are validated alone and then
 * against the same canonical ownership/current-snapshot contract a save uses.
 * No path, session token or target field is accepted.
 */
export function parseRegisterRecoveredAncestorPayload(
  input: unknown,
): PayloadResult<RegisterRecoveredAncestorPayload> {
  if (!isPlainRecord(input)) return invalid("recovered ancestor payload must be an object");
  if (!hasExactKeys(input, ["document", "history"])) {
    return invalid("recovered ancestor payload must contain exactly document and history");
  }
  const parsedDocument = parseMoleculeDocument(input["document"]);
  if (!parsedDocument.ok) {
    return invalid("document failed canonical validation", parsedDocument.diagnostics);
  }
  if (!isPlainRecord(input["history"])) {
    return invalid("history must be a HistoryGraph");
  }
  const parsedHistory = parseHistoryGraph(input["history"]);
  if (!parsedHistory.ok) {
    return invalid("history failed canonical validation", parsedHistory.diagnostics);
  }
  const request = parseSaveRequest({
    schemaVersion: SCHEMA_VERSION,
    baseRevision: parsedDocument.value.revision,
    document: parsedDocument.value,
    history: parsedHistory.value,
  });
  if (!request.ok) {
    return invalid("recovered ancestor failed canonical validation", request.diagnostics);
  }
  return {
    ok: true,
    value: {
      document: request.value.document satisfies MoleculeDocument,
      history: parsedHistory.value satisfies HistoryGraph,
    },
  };
}

const CREATE_KEYS = [
  "name",
  "molecule",
  "topology",
  "residues",
  "features",
  "primers",
  "translations",
  "provenance",
  "creation",
] as const;

const CREATE_REQUIRED_KEYS = ["name", "molecule", "topology", "residues"] as const;

const CREATE_MOLECULES: ReadonlySet<string> = new Set(["dna", "rna", "protein"]);
const CREATE_TOPOLOGIES: ReadonlySet<string> = new Set(["linear", "circular"]);

/** Core's display-text bound for `name` (see `nonEmptyTextSchema`). */
const MAX_NAME_LENGTH = 1024;

/**
 * Bounds for a record selection: a molecule file with more records than this is
 * refused instead of being inspected, and one Open request opens at most this
 * many. Both are far above any real multi-record file.
 */
const MAX_RECORD_INDEX = 100_000;
const MAX_RECORD_SELECTION = 256;

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function isRecordArray(value: unknown): value is readonly Record<string, unknown>[] {
  return Array.isArray(value) && value.every(isPlainRecord);
}

/** A bounded display-text field: 1..`maxLength` characters. */
function parseText(value: unknown, field: string, maxLength: number): PayloadResult<string> {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) {
    return invalid(`${field} must be 1-${String(maxLength)} characters`);
  }
  return { ok: true, value };
}

/** A field restricted to a documented set of string values. */
function parseChoice(
  value: unknown,
  allowed: ReadonlySet<string>,
  message: string,
): PayloadResult<string> {
  if (typeof value !== "string" || !allowed.has(value)) return invalid(message);
  return { ok: true, value };
}

/** The four required create fields, validated before any optional section. */
interface CreateBasics {
  readonly name: string;
  readonly molecule: MoleculeType;
  readonly topology: CreateDocumentPayload["topology"];
  readonly residues: string;
}

function parseCreateBasics(input: Record<string, unknown>): PayloadResult<CreateBasics> {
  const name = parseText(input["name"], "name", MAX_NAME_LENGTH);
  if (!name.ok) return name;
  const molecule = parseChoice(
    input["molecule"],
    CREATE_MOLECULES,
    "molecule must be dna, rna or protein",
  );
  if (!molecule.ok) return molecule;
  const topology = parseChoice(
    input["topology"],
    CREATE_TOPOLOGIES,
    "topology must be linear or circular",
  );
  if (!topology.ok) return topology;
  const residues = input["residues"];
  if (typeof residues !== "string") return invalid("residues must be a string");
  if (residues.length > DOCUMENT_LIMITS.maxResidues) {
    return invalid(`residues must be at most ${String(DOCUMENT_LIMITS.maxResidues)} characters`);
  }
  return {
    ok: true,
    value: {
      name: name.value,
      molecule: molecule.value as MoleculeType,
      topology: topology.value as CreateDocumentPayload["topology"],
      residues,
    },
  };
}

const CREATE_COLLECTION_BINDINGS = [
  ["features", "maxFeatures"],
  ["primers", "maxPrimers"],
  ["translations", "maxTranslations"],
  ["provenance", "maxProvenanceRecords"],
] as const;

/** Each optional annotation array is a record array within its documented bound. */
function checkCreateCollections(
  input: Record<string, unknown>,
): { readonly ok: true } | PayloadFailure {
  for (const [key, limit] of CREATE_COLLECTION_BINDINGS) {
    const value = input[key];
    if (value === undefined) continue;
    if (!isRecordArray(value)) return invalid(`${key} must be an array of objects`);
    if (value.length > DOCUMENT_LIMITS[limit]) {
      return invalid(`${key} must contain at most ${String(DOCUMENT_LIMITS[limit])} entries`);
    }
  }
  return { ok: true };
}

const CREATION_KEYS = ["label", "parameters"] as const;

/**
 * The optional creation History node. `parameters` is renderer-supplied and the
 * root event carries it into the graph the renderer seeds, so it passes the same
 * finite JSON resource gate core applies before a graph is parsed: a Date,
 * non-finite number, oversized string or deeply nested value cannot create a
 * response the core authority then refuses.
 */
function parseCreationNode(value: unknown): PayloadResult<CreateDocumentPayload["creation"]> {
  if (value === undefined) return { ok: true, value: undefined };
  if (!isPlainRecord(value)) return invalid("creation must be an object");
  const keys = Object.keys(value);
  if (
    keys.length !== CREATION_KEYS.length ||
    !keys.includes("label") ||
    !keys.includes("parameters")
  ) {
    return invalid("creation may contain only label and parameters");
  }
  const label = parseText(value["label"], "creation.label", MAX_NAME_LENGTH);
  if (!label.ok) return label;
  const parameters = value["parameters"];
  if (!isPlainRecord(parameters)) {
    return invalid("creation.parameters must be an object");
  }
  const parameterIssues = checkJsonResourceBounds(parameters);
  if (parameterIssues.length > 0) {
    return invalid(
      "creation.parameters must be a bounded JSON object",
      parameterIssues.map((issue) => diagnostic(issue.code, issue.path, issue.message)),
    );
  }
  return { ok: true, value: { label: label.value, parameters: parameters as JsonObject } };
}

/** Attach whichever optional annotation arrays the request carried. */
function withCollections(
  input: Record<string, unknown>,
  basics: CreateBasics,
): CreateDocumentPayload {
  return {
    ...basics,
    ...(input["features"] === undefined
      ? {}
      : { features: input["features"] as readonly Feature[] }),
    ...(input["primers"] === undefined ? {} : { primers: input["primers"] as readonly Primer[] }),
    ...(input["translations"] === undefined
      ? {}
      : { translations: input["translations"] as readonly Translation[] }),
    ...(input["provenance"] === undefined
      ? {}
      : { provenance: input["provenance"] as readonly ProvenanceRecord[] }),
  };
}

function withCreation(
  payload: CreateDocumentPayload,
  creation: CreateDocumentPayload["creation"],
): CreateDocumentPayload {
  return creation === undefined ? payload : { ...payload, creation };
}

/**
 * Validate a new-document description.
 *
 * Shape and size are checked here so the service never assembles a document
 * from unbounded input; residue alphabet, topology rules, segment bounds and
 * id uniqueness stay with `parseMoleculeDocument`, which the service runs on the
 * assembled document. The annotation arrays are typed at this boundary because
 * core is their validator, not this parser.
 */
export function parseCreatePayload(input: unknown): PayloadResult<CreateDocumentPayload> {
  if (!isPlainRecord(input)) return invalid("create payload must be an object");
  if (!hasOnlyKeys(input, CREATE_KEYS)) {
    return invalid(
      `create payload may contain only ${CREATE_KEYS.join(", ")}; a path or any other field is refused`,
    );
  }
  const missing = CREATE_REQUIRED_KEYS.find(
    (key) => !Object.prototype.hasOwnProperty.call(input, key),
  );
  if (missing !== undefined) return invalid(`create payload must contain ${missing}`);

  const basics = parseCreateBasics(input);
  if (!basics.ok) return basics;
  const collections = checkCreateCollections(input);
  if (!collections.ok) return collections;
  const creation = parseCreationNode(input["creation"]);
  if (!creation.ok) return creation;
  return { ok: true, value: withCreation(withCollections(input, basics.value), creation.value) };
}

const CREATE_GEL_KEYS = ["name", "lanes", "markerLadderId", "agarosePercent", "buffer"] as const;

const GEL_BUFFERS: ReadonlySet<string> = new Set(["TBE", "TAE"]);

function parseAgarosePercent(value: unknown): PayloadResult<number> {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < GEL_LIMITS.minAgarosePercent ||
    value > GEL_LIMITS.maxAgarosePercent
  ) {
    return invalid(
      `agarosePercent must be a number between ${String(GEL_LIMITS.minAgarosePercent)} and ${String(GEL_LIMITS.maxAgarosePercent)}`,
    );
  }
  return { ok: true, value };
}

function parseGelLanes(value: unknown): PayloadResult<readonly GelLane[]> {
  if (!isRecordArray(value)) return invalid("lanes must be an array of objects");
  if (value.length === 0 || value.length > GEL_LIMITS.maxLanes) {
    return invalid(`lanes must contain 1-${String(GEL_LIMITS.maxLanes)} entries`);
  }
  return { ok: true, value: value as readonly GelLane[] };
}

/**
 * Validate the shape of a gel creation request. Lane objects are only checked
 * for being records here; `parseGelDocument` runs on the assembled document in
 * the service, which is the single authority for lane kind, mode, enzyme and
 * residue rules.
 */
export function parseCreateGelPayload(input: unknown): PayloadResult<CreateGelDocumentPayload> {
  if (!isPlainRecord(input)) return invalid("gel create payload must be an object");
  if (!hasExactKeys(input, CREATE_GEL_KEYS)) {
    return invalid(
      `gel create payload must contain exactly ${CREATE_GEL_KEYS.join(", ")}; a path or any other field is refused`,
    );
  }
  const name = parseText(input["name"], "name", MAX_NAME_LENGTH);
  if (!name.ok) return name;
  const markerLadderId = parseText(
    input["markerLadderId"],
    "markerLadderId",
    GEL_LIMITS.maxLadderIdLength,
  );
  if (!markerLadderId.ok) return markerLadderId;
  const agarosePercent = parseAgarosePercent(input["agarosePercent"]);
  if (!agarosePercent.ok) return agarosePercent;
  const buffer = parseChoice(input["buffer"], GEL_BUFFERS, "buffer must be TBE or TAE");
  if (!buffer.ok) return buffer;
  const lanes = parseGelLanes(input["lanes"]);
  if (!lanes.ok) return lanes;
  return {
    ok: true,
    value: {
      name: name.value,
      lanes: lanes.value,
      markerLadderId: markerLadderId.value,
      agarosePercent: agarosePercent.value,
      buffer: buffer.value as CreateGelDocumentPayload["buffer"],
    },
  };
}

export function parseSaveGelPayload(input: unknown): PayloadResult<SaveGelDocumentPayload> {
  if (!isPlainRecord(input)) return invalid("gel save payload must be an object");
  if (!hasExactKeys(input, ["documentId", "document"])) {
    return invalid("gel save payload must contain exactly documentId and document");
  }
  const documentId = parseToken(input["documentId"], "documentId");
  if (!documentId.ok) return documentId;
  const parsedDocument = parseGelDocument(input["document"]);
  if (!parsedDocument.ok) {
    return invalid("gel document failed canonical validation", parsedDocument.diagnostics);
  }
  return { ok: true, value: { documentId: documentId.value, document: parsedDocument.value } };
}

export function parseDocumentIdPayload(input: unknown): PayloadResult<DocumentIdPayload> {
  if (!isPlainRecord(input)) return invalid("document payload must be an object");
  if (!hasExactKeys(input, ["documentId"])) {
    return invalid("document payload must contain exactly documentId");
  }
  const documentId = parseToken(input["documentId"], "documentId");
  if (!documentId.ok) return documentId;
  return { ok: true, value: { documentId: documentId.value } };
}

/**
 * The OS-dropped-file payload. It arrives from the trusted preload, which
 * already resolved the DOM `File` to a path with `webUtils.getPathForFile`, but
 * it is still re-validated like every IPC payload: exactly one `path` key (no
 * smuggled field), a bounded absolute path, and no NUL byte.
 */
export function parseDroppedFilePayload(input: unknown): PayloadResult<DroppedFilePayload> {
  if (!isPlainRecord(input)) return invalid("dropped-file payload must be an object");
  if (!hasExactKeys(input, ["path"])) {
    return invalid("dropped-file payload must contain exactly path; no other field is accepted");
  }
  const path = input["path"];
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    path.length > DROPPED_FILE_PATH_CHARACTER_LIMIT
  ) {
    return invalid(
      `path must be a 1-${String(DROPPED_FILE_PATH_CHARACTER_LIMIT)} character absolute path`,
    );
  }
  // eslint-disable-next-line no-control-regex -- a filesystem path must reject NUL
  if (/\u0000/u.test(path)) {
    return invalid("path must not contain a NUL character");
  }
  if (!isAbsolute(path)) {
    return invalid("path must be an absolute path");
  }
  return { ok: true, value: { path } };
}

/**
 * A document-level policy write. Null is the explicit "use the application
 * defaults" state, not a missing field; the policy itself is validated against
 * the same core bounds the settings file and project manifest enforce.
 */
export function parseDocumentHybridizationPayload(
  input: unknown,
): PayloadResult<DocumentHybridizationPayload> {
  if (!isPlainRecord(input)) return invalid("hybridization payload must be an object");
  if (!hasExactKeys(input, ["documentId", "policy"])) {
    return invalid("hybridization payload must contain exactly documentId and policy");
  }
  const documentId = parseToken(input["documentId"], "documentId");
  if (!documentId.ok) return documentId;
  const raw = input["policy"];
  if (raw === null) {
    return { ok: true, value: { documentId: documentId.value, policy: null } };
  }
  const read = readHybridizationPolicy(raw);
  if (!read.ok) {
    return invalid(
      read.kind === "field"
        ? read.message
        : "policy must be null or contain mismatchPolicy, minimumAnnealedBases and minimumTmCelsius, and may contain anchoring",
    );
  }
  return {
    ok: true,
    value: { documentId: documentId.value, policy: read.policy },
  };
}

/**
 * A record-open request names the pending inspection and the record indices the
 * user chose. The inspection is the authority for what exists; this parser only
 * bounds the index list, so a renderer cannot ask for an arbitrary record count.
 */
export function parseOpenRecordsPayload(input: unknown): PayloadResult<OpenRecordsPayload> {
  if (!isPlainRecord(input)) return invalid("open-records payload must be an object");
  if (!hasExactKeys(input, ["inspectionId", "indices"])) {
    return invalid("open-records payload must contain exactly inspectionId and indices");
  }
  const inspectionId = parseToken(input["inspectionId"], "inspectionId");
  if (!inspectionId.ok) return inspectionId;
  const indices = parseRecordIndices(input["indices"]);
  if (!indices.ok) return indices;
  return { ok: true, value: { inspectionId: inspectionId.value, indices: indices.value } };
}

/** A bounded, de-duplicated, order-preserving list of record positions. */
function parseRecordIndices(raw: unknown): PayloadResult<readonly number[]> {
  if (!Array.isArray(raw) || raw.length === 0) {
    return invalid("indices must be a non-empty array of record positions");
  }
  if (raw.length > MAX_RECORD_SELECTION) {
    return invalid(`indices may name at most ${String(MAX_RECORD_SELECTION)} records`);
  }
  const seen = new Set<number>();
  const indices: number[] = [];
  for (const entry of raw) {
    if (
      typeof entry !== "number" ||
      !Number.isInteger(entry) ||
      entry < 0 ||
      entry > MAX_RECORD_INDEX
    ) {
      return invalid("every index must be a non-negative integer record position");
    }
    if (seen.has(entry)) continue;
    seen.add(entry);
    indices.push(entry);
  }
  return { ok: true, value: indices };
}

export function parseImportFeaturesPayload(input: unknown): PayloadResult<ImportFeaturesPayload> {
  if (!isPlainRecord(input)) return invalid("feature-import payload must be an object");
  if (!hasExactKeys(input, ["documentId"])) {
    return invalid("feature-import payload must contain exactly documentId");
  }
  const documentId = parseToken(input["documentId"], "documentId");
  if (!documentId.ok) return documentId;
  return { ok: true, value: { documentId: documentId.value } };
}

/**
 * A tabular export payload: a base file name and the renderer-built text. Both
 * exports share the shape, so the checks live once and the label keeps each
 * refusal readable.
 */
function parseTabularExportWritePayload(
  input: unknown,
  label: string,
  fileNameLimit: number,
  textLimit: number,
): PayloadResult<{ readonly suggestedFileName: string; readonly text: string }> {
  if (!isPlainRecord(input)) return invalid(`${label} payload must be an object`);
  if (!hasExactKeys(input, ["suggestedFileName", "text"])) {
    return invalid(`${label} payload must contain exactly suggestedFileName and text`);
  }
  const suggestedFileName = input["suggestedFileName"];
  if (
    typeof suggestedFileName !== "string" ||
    suggestedFileName.length === 0 ||
    suggestedFileName.length > fileNameLimit
  ) {
    return invalid(`suggestedFileName must be a 1-${String(fileNameLimit)} character file name`);
  }
  // eslint-disable-next-line no-control-regex -- a base file name must reject NUL and path separators
  if (/[\\/:\u0000]/u.test(suggestedFileName)) {
    return invalid("suggestedFileName must be a base name, not a path");
  }
  const text = input["text"];
  if (typeof text !== "string" || text.length === 0 || text.length > textLimit) {
    return invalid(`text must contain 1 to ${String(textLimit)} characters`);
  }
  return { ok: true, value: { suggestedFileName, text } };
}

export function parseFeatureExportWritePayload(
  input: unknown,
): PayloadResult<FeatureExportWritePayload> {
  return parseTabularExportWritePayload(
    input,
    "feature export",
    FEATURE_EXPORT_FILE_NAME_CHARACTER_LIMIT,
    FEATURE_EXPORT_TEXT_CHARACTER_LIMIT,
  );
}

export function parsePrimerExportWritePayload(
  input: unknown,
): PayloadResult<PrimerExportWritePayload> {
  return parseTabularExportWritePayload(
    input,
    "primer export",
    PRIMER_EXPORT_FILE_NAME_CHARACTER_LIMIT,
    PRIMER_EXPORT_TEXT_CHARACTER_LIMIT,
  );
}

export function parseExportPayload(input: unknown): PayloadResult<DocumentExportPayload> {
  if (!isPlainRecord(input)) return invalid("export payload must be an object");
  if (!hasExactKeys(input, ["documentId", "document", "history", "formatId"])) {
    return invalid(
      "export payload must contain exactly documentId, document, history and formatId",
    );
  }
  const formatId = input["formatId"];
  if (!isDocumentFormatId(formatId)) {
    return invalid("formatId must be a supported document format");
  }
  const base = parseSavePayload({
    documentId: input["documentId"],
    document: input["document"],
    history: input["history"],
  });
  if (!base.ok) return base;
  return {
    ok: true,
    value: {
      documentId: base.value.documentId,
      document: base.value.document,
      history: base.value.history,
      formatId,
    },
  };
}

const COLLISION_POLICIES: ReadonlySet<BatchCollisionPolicy> = new Set(["suffix", "skip", "fail"]);

export function parseBatchPlanPayload(input: unknown): PayloadResult<BatchPlanPayload> {
  if (!isPlainRecord(input)) return invalid("batch plan payload must be an object");
  if (!hasExactKeys(input, ["sourceFormatId", "targetFormatId", "collisionPolicy"])) {
    return invalid(
      "batch plan payload must contain exactly sourceFormatId, targetFormatId and collisionPolicy",
    );
  }
  const sourceFormatId = input["sourceFormatId"];
  const targetFormatId = input["targetFormatId"];
  const collisionPolicy = input["collisionPolicy"];
  if (!isDocumentFormatId(sourceFormatId)) {
    return invalid("sourceFormatId must be a supported document format");
  }
  if (!isDocumentFormatId(targetFormatId)) {
    return invalid("targetFormatId must be a supported document format");
  }
  if (
    typeof collisionPolicy !== "string" ||
    !COLLISION_POLICIES.has(collisionPolicy as BatchCollisionPolicy)
  ) {
    return invalid("collisionPolicy must be suffix, skip or fail");
  }
  return {
    ok: true,
    value: {
      sourceFormatId,
      targetFormatId,
      collisionPolicy: collisionPolicy as BatchCollisionPolicy,
    },
  };
}

export function parseBatchRunPayload(input: unknown): PayloadResult<{ readonly batchId: string }> {
  if (!isPlainRecord(input)) return invalid("batch run payload must be an object");
  if (!hasExactKeys(input, ["batchId"])) {
    return invalid("batch run payload must contain exactly batchId");
  }
  const batchId = parseToken(input["batchId"], "batchId");
  if (!batchId.ok) return batchId;
  return { ok: true, value: { batchId: batchId.value } };
}

export function parseHistoryTrimPlanPayload(input: unknown): PayloadResult<HistoryTrimPlanPayload> {
  if (!isPlainRecord(input)) return invalid("History trim plan payload must be an object");
  if (!hasExactKeys(input, ["maxDepth"])) {
    return invalid("History trim plan payload must contain exactly maxDepth");
  }
  const maxDepth = input["maxDepth"];
  if (typeof maxDepth !== "number" || !Number.isSafeInteger(maxDepth) || maxDepth < 1) {
    return invalid("maxDepth must be a positive safe integer");
  }
  return { ok: true, value: { maxDepth } };
}

export function parseSaveSelectedHistoryTrimPayload(
  input: unknown,
): PayloadResult<SaveSelectedHistoryTrimPayload> {
  if (!isPlainRecord(input)) {
    return invalid("Save Selected History trim payload must be an object");
  }
  if (!hasExactKeys(input, ["batchId", "entryIds"])) {
    return invalid("Save Selected History trim payload must contain exactly batchId and entryIds");
  }
  const batchId = parseToken(input["batchId"], "batchId");
  if (!batchId.ok) return batchId;
  const rawEntryIds = input["entryIds"];
  if (!Array.isArray(rawEntryIds) || rawEntryIds.length > 5_000) {
    return invalid("entryIds must be an array of at most 5000 plan entry ids");
  }
  const entryIds: string[] = [];
  for (const rawEntryId of rawEntryIds) {
    const entryId = parseToken(rawEntryId, "entryIds item");
    if (!entryId.ok) return entryId;
    entryIds.push(entryId.value);
  }
  if (new Set(entryIds).size !== entryIds.length) {
    return invalid("entryIds must not contain duplicates");
  }
  return { ok: true, value: { batchId: batchId.value, entryIds } };
}

export function parseCollectionIdPayload(input: unknown): PayloadResult<CollectionIdPayload> {
  if (!isPlainRecord(input)) return invalid("collection payload must be an object");
  if (!hasExactKeys(input, ["collectionId"])) {
    return invalid("collection payload must contain exactly collectionId");
  }
  const collectionId = parseToken(input["collectionId"], "collectionId");
  if (!collectionId.ok) return collectionId;
  return { ok: true, value: { collectionId: collectionId.value } };
}

export function parseRecentIdPayload(input: unknown): PayloadResult<RecentIdPayload> {
  if (!isPlainRecord(input)) return invalid("recent payload must be an object");
  if (!hasExactKeys(input, ["recentId"])) {
    return invalid("recent payload must contain exactly recentId");
  }
  const recentId = parseToken(input["recentId"], "recentId");
  if (!recentId.ok) return recentId;
  return { ok: true, value: { recentId: recentId.value } };
}

export function parseRecoveryIdPayload(input: unknown): PayloadResult<RecoveryIdPayload> {
  if (!isPlainRecord(input)) return invalid("recovery payload must be an object");
  if (!hasExactKeys(input, ["recoveryId"])) {
    return invalid("recovery payload must contain exactly recoveryId");
  }
  const recoveryId = parseToken(input["recoveryId"], "recoveryId");
  if (!recoveryId.ok) return recoveryId;
  return { ok: true, value: { recoveryId: recoveryId.value } };
}

export function rejectOpenPayload(input: unknown): PayloadResult<undefined> {
  if (input === undefined || input === null) return { ok: true, value: undefined };
  return invalid("open does not accept a payload");
}
