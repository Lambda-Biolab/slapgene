/**
 * First implementation of the frozen core `DocumentRepository` port.
 *
 * Six formats are supported. Five flat/single-molecule codecs (`snapgene-dna`,
 * GenBank, FASTA, FASTQ and EMBL) treat the injected byte store as one document
 * file. The repository owns the in-memory save revision and refuses a save
 * whose `baseRevision` is not the revision it last saved or loaded. FASTA and
 * FASTQ multi-record files fail a single-document load with the codec's named
 * `multiple-records` diagnostic rather than being truncated.
 * - `opengene-project` treats the byte store as one v2 container and updates a
 *   single document in place, preserving every other document, its History,
 *   save points, legacy payloads and unknown entries.
 *
 * The store is a byte port, not a filesystem. A desktop file service supplies
 * the crash-safe write from `recovery.ts`; tests use in-memory stores. Codec
 * diagnostics are returned on the result and are never swallowed.
 */
import {
  isGelDocument,
  parseLoadResult,
  parseSaveRequest,
  parseSaveResult,
  SCHEMA_VERSION,
  type Diagnostic,
  type DocumentRepository,
  type HistoryGraph,
  type LoadResult,
  type RepositoryCapabilities,
  type SavePoint,
  type SaveRequest,
  type SaveResult,
  type Timestamp,
} from "@slapgene/core";

import {
  EMBL_CAPABILITIES,
  FASTA_CAPABILITIES,
  FASTQ_CAPABILITIES,
  FORMAT_IDS,
  GENBANK_CAPABILITIES,
  PROJECT_CAPABILITIES,
  SNAPGENE_CAPABILITIES,
} from "./capabilities.js";
import { diagnostic, warning } from "./diagnostics.js";
import { parseEmbl, writeEmbl } from "./embl.js";
import { parseFasta, writeFasta } from "./fasta.js";
import { parseFastq, writeFastq, type FastqPhredOffset } from "./fastq.js";
import { parseGenbank, writeGenbank } from "./genbank.js";
import * as historyNativePreservation from "./history-native-preservation.js";
import { decodeSnapgeneNativeDocumentHistory } from "./history-snapgene-reader.js";
import {
  historyFingerprint,
  readProjectFile,
  reconcileNativePersistence,
  upsertProjectDocument,
  writeProjectFile,
  type ProjectClock,
  type ProjectDocumentRecord,
  type ProjectFile,
} from "./project.js";
import {
  parseSnapGeneDna,
  snapgeneBytesContainHistoryPackets,
  writeSnapGeneDna,
} from "./snapgene.js";

export const REPOSITORY_FORMAT_IDS = Object.freeze({
  snapgeneDna: FORMAT_IDS.snapgeneDna,
  genbank: FORMAT_IDS.genbank,
  fasta: FORMAT_IDS.fasta,
  fastq: FORMAT_IDS.fastq,
  embl: FORMAT_IDS.embl,
  opengeneProject: FORMAT_IDS.opengeneProject,
});

export type RepositoryFormatId = (typeof REPOSITORY_FORMAT_IDS)[keyof typeof REPOSITORY_FORMAT_IDS];

export interface RepositoryByteStore {
  /** Return the current bytes, or `null` when the target does not exist. */
  read(): Uint8Array | null;
  /** Replace the target bytes. Throwing is surfaced as a rejected save. */
  write(bytes: Uint8Array): void;
}

export interface DocumentRepositoryOptions {
  readonly formatId: RepositoryFormatId;
  readonly store: RepositoryByteStore;
  readonly now: () => Timestamp;
  /** Bound document ID for single-document formats. */
  readonly documentId?: string;
  /**
   * Display name for a flat format with no reliable title field. A `.dna`
   * file uses the chosen file base name when the caller has one; direct
   * repository callers keep the parser fallback.
   */
  readonly displayName?: string;
  /** Project identity for a newly created v2 container. */
  readonly projectId?: string;
  /** Phred offset used when loading FASTQ. Defaults to 33 (Sanger). */
  readonly fastqPhredOffset?: FastqPhredOffset;
}

const CAPABILITIES: Readonly<Record<RepositoryFormatId, RepositoryCapabilities>> = Object.freeze({
  [FORMAT_IDS.snapgeneDna]: SNAPGENE_CAPABILITIES,
  [FORMAT_IDS.genbank]: GENBANK_CAPABILITIES,
  [FORMAT_IDS.fasta]: FASTA_CAPABILITIES,
  [FORMAT_IDS.fastq]: FASTQ_CAPABILITIES,
  [FORMAT_IDS.embl]: EMBL_CAPABILITIES,
  [FORMAT_IDS.opengeneProject]: PROJECT_CAPABILITIES,
});

function capabilitiesFor(formatId: RepositoryFormatId): RepositoryCapabilities {
  const capabilities = CAPABILITIES[formatId];
  if (capabilities === undefined) {
    throw new RangeError(`Unknown repository format ${JSON.stringify(formatId)}`);
  }
  return capabilities;
}

function errorDiagnostics(diagnostics: readonly Diagnostic[]): readonly Diagnostic[] {
  return diagnostics.filter((entry) => entry.severity === "error");
}

function requestDocumentId(request: SaveRequest): string {
  const candidate = (request as unknown as { document?: { documentId?: unknown } }).document
    ?.documentId;
  return typeof candidate === "string" && candidate.length > 0 ? candidate : "repository:unknown";
}

function rejectSave(
  documentId: string,
  reason: "stale" | "unsupported" | "invalid",
  diagnostics: readonly Diagnostic[],
  currentRevision: number | null,
): SaveResult {
  return {
    status: "rejected",
    schemaVersion: SCHEMA_VERSION,
    documentId,
    reason,
    diagnostics,
    currentRevision,
  };
}

function rejectUnsupportedDnaHistoryV2(
  documentId: string,
  currentRevision: number | null,
): SaveResult {
  return finalizeSave(
    rejectSave(
      documentId,
      "unsupported",
      [
        diagnostic(
          "repository.history-v2-unsupported",
          "$.history",
          "SnapGene .dna saving does not yet support History schema v2",
        ),
      ],
      currentRevision,
    ),
  );
}

function unsupportedDnaHistoryRefusal(
  formatId: string,
  request: SaveRequest,
  documentId: string,
  currentRevision: number | null,
): SaveResult | null {
  if (formatId !== FORMAT_IDS.snapgeneDna || request.history === null) {
    return null;
  }
  return rejectUnsupportedDnaHistoryV2(documentId, currentRevision);
}

function documentBindingFailure(
  documentId: string,
  boundDocumentId: string | undefined,
  currentRevisions: ReadonlyMap<string, number>,
): SaveResult {
  return finalizeSave(
    rejectSave(
      documentId,
      "invalid",
      [
        diagnostic(
          "repository.document-mismatch",
          "$.document.documentId",
          `This repository is bound to ${JSON.stringify(boundDocumentId)} and cannot save ${JSON.stringify(documentId)}`,
        ),
      ],
      currentRevisions.get(boundDocumentId ?? "") ?? null,
    ),
  );
}

function singleDocumentSaveDiagnostics(
  formatId: string,
  encodedDiagnostics: readonly Diagnostic[],
  history: SaveRequest["history"],
): readonly Diagnostic[] {
  if (history === null) return encodedDiagnostics;
  return [
    ...encodedDiagnostics,
    warning(
      "repository.history-not-persisted",
      "$.history",
      `Format ${JSON.stringify(formatId)} has no History representation; the ${String(history.events.length)} event History graph is not saved`,
    ),
  ];
}

type ProjectSaveRequest = Omit<SaveRequest, "history"> & { readonly history: HistoryGraph | null };

function finalizeSave(result: SaveResult): SaveResult {
  const parsed = parseSaveResult(result);
  if (parsed.ok) {
    return parsed.value;
  }
  return rejectSave(
    (result as { documentId?: string }).documentId ?? "repository:unknown",
    "invalid",
    parsed.diagnostics,
    null,
  );
}

function finalizeLoad(result: LoadResult): LoadResult {
  const parsed = parseLoadResult(result);
  if (parsed.ok) {
    return parsed.value;
  }
  return {
    status: "failed",
    schemaVersion: SCHEMA_VERSION,
    documentId: "documentId" in result ? result.documentId : null,
    reason: "invalid",
    diagnostics: parsed.diagnostics,
  };
}

function failedLoad(
  documentId: string | null,
  reason: "not-found" | "invalid" | "unsupported",
  diagnostics: readonly Diagnostic[],
): LoadResult {
  return {
    status: "failed",
    schemaVersion: SCHEMA_VERSION,
    documentId,
    reason,
    diagnostics,
  };
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

interface StoredBytes {
  readonly ok: true;
  readonly bytes: Uint8Array | null;
}

interface StoredBytesFailure {
  readonly ok: false;
  readonly message: string;
}

function readStoredBytes(store: RepositoryByteStore): StoredBytes | StoredBytesFailure {
  try {
    return { ok: true, bytes: store.read() };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

interface LoadedHistoryDecode {
  readonly history: HistoryGraph | null;
  readonly diagnostics: readonly Diagnostic[];
}

/**
 * Decode native History through the reader for a flat `.dna`. The reader owns
 * packet classification and returns `ok` with `null` when no History packets
 * are retained. Unsupported or invalid packets keep the molecule loadable with
 * the reader's precise diagnostics and no fabricated graph.
 */
function decodeLoadedHistory(
  formatId: RepositoryFormatId,
  document: SaveRequest["document"],
  parsedDiagnostics: readonly Diagnostic[],
): LoadedHistoryDecode {
  if (formatId !== FORMAT_IDS.snapgeneDna) {
    return { history: null, diagnostics: parsedDiagnostics };
  }
  const decoded = decodeSnapgeneNativeDocumentHistory(document);
  if (!decoded.ok) {
    return {
      history: null,
      diagnostics: [...parsedDiagnostics, ...decoded.diagnostics],
    };
  }
  if (decoded.value === null) {
    return { history: null, diagnostics: parsedDiagnostics };
  }
  return {
    history: decoded.value,
    diagnostics: [
      ...parsedDiagnostics.filter((entry) => entry.code !== "codec.dna.history-not-imported"),
      ...decoded.diagnostics,
    ],
  };
}

/**
 * The `stale` rejection for an unchanged or older revision, or null. For a
 * project, an equal revision is accepted only when its validated History
 * graph fingerprint changed.
 */
function staleSaveResult(
  documentId: string,
  revision: number,
  current: number | undefined,
  historyFingerprintChanged = false,
): SaveResult | null {
  if (current === undefined || revision > current) {
    return null;
  }
  if (revision === current && historyFingerprintChanged) {
    return null;
  }
  return finalizeSave(
    rejectSave(
      documentId,
      "stale",
      [
        diagnostic(
          "repository.stale-revision",
          "$.baseRevision",
          `Save revision ${String(revision)} is not newer than the current saved revision ${String(current)}; the document state is stale or unchanged`,
        ),
      ],
      current,
    ),
  );
}

function staleProjectSaveResult(
  documentId: string,
  revision: number,
  requestHistoryFingerprint: string | null,
  existingRecord: ProjectDocumentRecord | undefined,
  currentRevisions: ReadonlyMap<string, number>,
): SaveResult | null {
  const current = existingRecord?.document.revision ?? currentRevisions.get(documentId);
  const historyFingerprintChanged =
    existingRecord !== undefined &&
    historyFingerprint(existingRecord.history) !== requestHistoryFingerprint;
  return staleSaveResult(documentId, revision, current, historyFingerprintChanged);
}

function hasNativePreservationContext(
  document: SaveRequest["document"],
  history: HistoryGraph | null,
): boolean {
  const field = historyNativePreservation.NATIVE_PRESERVATION_METADATA_FIELD;
  if (Object.hasOwn(document.metadata, field)) return true;
  return (
    history?.states.some(
      (state) =>
        state.kind === "snapshot" &&
        state.availability === "available" &&
        Object.hasOwn(state.document.metadata, field),
    ) ?? false
  );
}

/**
 * Compare stale state on the same read-normalized History representation a
 * reopen would expose. Read loading downgrades persisted preservation
 * eligibility because no source bytes are present; without this equivalence a
 * same-revision retry could look changed only due to that derived downgrade
 * and overwrite the stored project instead of being refused as stale.
 */
function staleRequestHistoryFingerprint(
  document: SaveRequest["document"],
  history: HistoryGraph | null,
  writeFingerprint: string | null,
): string | null {
  if (!hasNativePreservationContext(document, history)) return writeFingerprint;
  const normalized = reconcileNativePersistence(document, history, { phase: "read" });
  return historyFingerprint(normalized.history);
}

interface EncodedDocument {
  readonly bytes: Uint8Array;
  readonly diagnostics: readonly Diagnostic[];
}

interface EncodeFailure {
  readonly failure: readonly Diagnostic[];
}

/** Encode one document with the writer for this format. */
function encodeDocument(
  formatId: RepositoryFormatId,
  document: SaveRequest["document"],
  history: SaveRequest["history"],
): EncodedDocument | EncodeFailure {
  if (formatId === FORMAT_IDS.snapgeneDna) {
    // Always tell the SnapGene codec whether the repository has a History
    // graph. A flat .dna load may have history: null while its metadata keeps
    // an opaque 0x0B packet; omitting this argument would permit a changed
    // molecule to be written beside stale raw History.
    const encoded = writeSnapGeneDna(document, { history });
    if (!encoded.ok) {
      return { failure: encoded.diagnostics };
    }
    return { bytes: encoded.value, diagnostics: encoded.diagnostics };
  }
  const encoded =
    formatId === FORMAT_IDS.genbank
      ? writeGenbank(document)
      : formatId === FORMAT_IDS.fasta
        ? writeFasta(document)
        : formatId === FORMAT_IDS.fastq
          ? writeFastq(document)
          : writeEmbl(document);
  if (!encoded.ok) {
    return { failure: encoded.diagnostics };
  }
  return {
    bytes: new TextEncoder().encode(encoded.value),
    diagnostics: encoded.diagnostics,
  };
}

/**
 * Refuse to replace an existing `.dna` whose retained opaque History the
 * writer cannot preserve. The source document is irrelevant here: Save As (and
 * export) can target another file that already carries History, and the
 * writer only knows the source document's metadata.
 */
function existingDnaHistoryIssue(store: RepositoryByteStore): readonly Diagnostic[] | null {
  const stored = readStoredBytes(store);
  if (!stored.ok) {
    return [
      diagnostic("repository.read-failed", "$", `Byte store could not be read: ${stored.message}`),
    ];
  }
  if (stored.bytes === null) return null;
  if (!snapgeneBytesContainHistoryPackets(stored.bytes)) return null;
  return [
    diagnostic(
      "repository.history-target-unsupported",
      "$",
      "The existing target .dna file retains opaque History that SlapGene cannot write back; overwriting it is refused",
    ),
  ];
}

/** Reject an encode failure, naming unsupported History writes distinctly. */
function encodeFailureResult(
  formatId: RepositoryFormatId,
  documentId: string,
  failure: readonly Diagnostic[],
  current: number | undefined,
): SaveResult {
  const diagnostics = errorDiagnostics(failure);
  const unsupported =
    formatId === FORMAT_IDS.snapgeneDna &&
    diagnostics.some((entry) => entry.code === "codec.dna.history-write-unsupported");
  return finalizeSave(
    rejectSave(documentId, unsupported ? "unsupported" : "invalid", diagnostics, current ?? null),
  );
}

/** Refuse a SnapGene save whose existing target retains opaque History. */
function existingDnaTargetResult(
  formatId: RepositoryFormatId,
  store: RepositoryByteStore,
  documentId: string,
  current: number | undefined,
): SaveResult | null {
  if (formatId !== FORMAT_IDS.snapgeneDna) return null;
  const issue = existingDnaHistoryIssue(store);
  if (issue === null) return null;
  const unsupported = issue.some((entry) => entry.code === "repository.history-target-unsupported");
  return finalizeSave(
    rejectSave(documentId, unsupported ? "unsupported" : "invalid", issue, current ?? null),
  );
}

/** Store the bytes, returning diagnostics when the store rejects them. */
function writeStoredBytes(
  store: RepositoryByteStore,
  bytes: Uint8Array,
): readonly Diagnostic[] | null {
  try {
    store.write(bytes);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const refusalCode =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof (error as { code?: unknown }).code === "string"
        ? (error as { code: string }).code
        : null;
    return [
      diagnostic("repository.write-failed", "$", `Byte store rejected the save: ${message}`),
      ...(refusalCode === null || refusalCode === "write-failed"
        ? []
        : [diagnostic(`write.${refusalCode}`, "$", message)]),
    ];
  }
}

interface ExistingProjectRead {
  readonly existing: ProjectFile | null;
  readonly diagnostics: readonly Diagnostic[];
  readonly failure: readonly Diagnostic[] | null;
}

function readExistingProject(bytes: Uint8Array | null): ExistingProjectRead {
  if (bytes === null) {
    return { existing: null, diagnostics: [], failure: null };
  }
  const decoded = readProjectFile(bytes);
  if (!decoded.ok) {
    return { existing: null, diagnostics: [], failure: decoded.diagnostics };
  }
  return { existing: decoded.value, diagnostics: decoded.diagnostics, failure: null };
}

function projectIdIssue(
  existing: ProjectFile,
  configuredProjectId: string | undefined,
): Diagnostic | null {
  if (configuredProjectId === undefined || existing.manifest.projectId === configuredProjectId) {
    return null;
  }
  return diagnostic(
    "repository.project-id-mismatch",
    "$.projectId",
    `Container belongs to project ${JSON.stringify(existing.manifest.projectId)}, not ${JSON.stringify(configuredProjectId)}`,
  );
}

function savedPointFor(
  project: ProjectFile,
  documentId: string,
  revision: number,
  historyFingerprint: string | null,
  options: DocumentRepositoryOptions,
  capabilities: RepositoryCapabilities,
): SavePoint {
  const record = project.documents.find((entry) => entry.document.documentId === documentId);
  return (
    record?.savePoint ?? {
      documentId,
      revision,
      historyFingerprint,
      savedAt: options.now(),
      formatId: capabilities.formatId,
    }
  );
}

/** Decode a single-document file of any supported format. */
function parseStoredDocument(
  formatId: RepositoryFormatId,
  bytes: Uint8Array,
  documentId: string,
  phredOffset: FastqPhredOffset | undefined,
  displayName: string | undefined,
): ReturnType<typeof parseGenbank> {
  if (formatId === FORMAT_IDS.snapgeneDna) {
    return parseSnapGeneDna(bytes, {
      documentId,
      revision: 0,
      ...(displayName === undefined ? {} : { name: displayName }),
    });
  }
  const text = decodeUtf8(bytes);
  if (text === null) {
    return {
      ok: false,
      diagnostics: [
        diagnostic("repository.invalid-text", "$", `${formatId} bytes are not valid UTF-8 text`),
      ],
    };
  }
  if (formatId === FORMAT_IDS.genbank) {
    return parseGenbank(text, { documentId, revision: 0 });
  }
  if (formatId === FORMAT_IDS.fasta) {
    return parseFasta(text, { documentId, revision: 0 });
  }
  if (formatId === FORMAT_IDS.fastq) {
    return parseFastq(text, {
      documentId,
      revision: 0,
      ...(phredOffset === undefined ? {} : { phredOffset }),
    });
  }
  return parseEmbl(text, { documentId, revision: 0 });
}
interface ExistingProjectCheck {
  readonly read: ExistingProjectRead | null;
  readonly rejection: SaveResult | null;
}

/** Read the existing container and apply the identity and revision checks. */
function checkExistingProject(
  bytes: Uint8Array | null,
  documentId: string,
  revision: number,
  requestHistoryFingerprint: string | null,
  configuredProjectId: string | undefined,
  currentRevisions: ReadonlyMap<string, number>,
): ExistingProjectCheck {
  const read = readExistingProject(bytes);
  if (read.failure !== null) {
    return {
      read: null,
      rejection: finalizeSave(
        rejectSave(
          documentId,
          "invalid",
          [
            diagnostic(
              "repository.project-unreadable",
              "$",
              "The existing project container is invalid; refusing to overwrite it",
            ),
            ...read.failure,
          ],
          null,
        ),
      ),
    };
  }
  const existing = read.existing;
  if (existing === null) {
    return { read, rejection: null };
  }
  const existingRecord = existing.documents.find(
    (record) => record.document.documentId === documentId,
  );
  const idIssue = projectIdIssue(existing, configuredProjectId);
  if (idIssue !== null) {
    return {
      read,
      rejection: finalizeSave(
        rejectSave(documentId, "invalid", [idIssue], existingRecord?.document.revision ?? null),
      ),
    };
  }
  return {
    read,
    rejection: staleProjectSaveResult(
      documentId,
      revision,
      requestHistoryFingerprint,
      existingRecord,
      currentRevisions,
    ),
  };
}

function projectIdOf(
  existing: ProjectFile | null,
  configuredProjectId: string | undefined,
): string {
  if (existing !== null) {
    return existing.manifest.projectId;
  }
  return configuredProjectId ?? "opengene-project";
}

/**
 * Attach the bounded preservation context to a loaded native `.dna` document.
 * When History v2 is present the same context is mirrored on the current
 * snapshot so History's document equality invariant stays intact. No-History
 * `.dna` files without retained History packets keep their exact metadata.
 */
function preservedNativeLoad(
  formatId: RepositoryFormatId,
  bytes: Uint8Array,
  document: SaveRequest["document"],
  history: HistoryGraph | null,
  diagnostics: readonly Diagnostic[],
): { readonly document: SaveRequest["document"]; readonly history: HistoryGraph | null } | null {
  if (formatId !== FORMAT_IDS.snapgeneDna) return null;
  const context = historyNativePreservation.createNativePreservationContext({
    bytes,
    document,
    history,
    decodeDiagnostics: diagnostics,
  });
  if (!context.ok || context.value.nativeHistory.presence === "absent") return null;
  const assessment = historyNativePreservation.assessNativePreservation(context.value, {
    sourceBytes: bytes,
    imported: { document, history },
    current: { document, history },
  });
  if (assessment.contextFreshness.status !== "fresh") return null;
  const attached = historyNativePreservation.attachNativePreservationContext(
    document,
    context.value,
    history,
  );
  return attached.ok ? attached.value : null;
}

/**
 * Build a repository for one format. The returned object is stateless apart
 * from the last saved/loaded revision per document, which is the authority the
 * stale-save check compares against.
 */
export function createDocumentRepository(options: DocumentRepositoryOptions): DocumentRepository {
  const capabilities = capabilitiesFor(options.formatId);
  const clock: ProjectClock = { now: options.now };
  const currentRevisions = new Map<string, number>();
  let boundDocumentId = options.documentId;
  const configuredProjectId = options.projectId;

  const remember = (documentId: string, revision: number): void => {
    currentRevisions.set(documentId, revision);
  };

  const bind = (documentId: string): boolean => {
    if (boundDocumentId === undefined) {
      boundDocumentId = documentId;
      return true;
    }
    return boundDocumentId === documentId;
  };

  const saveSingleDocument = async (
    request: SaveRequest,
    documentId: string,
  ): Promise<SaveResult> => {
    const historyRefusal = unsupportedDnaHistoryRefusal(
      capabilities.formatId,
      request,
      documentId,
      currentRevisions.get(documentId) ?? null,
    );
    if (historyRefusal !== null) return historyRefusal;
    if (!bind(documentId)) {
      return documentBindingFailure(documentId, boundDocumentId, currentRevisions);
    }
    const current = currentRevisions.get(documentId);
    const stale = staleSaveResult(documentId, request.document.revision, current);
    if (stale !== null) {
      return stale;
    }

    const encoded = encodeDocument(options.formatId, request.document, request.history);
    if ("failure" in encoded) {
      return encodeFailureResult(options.formatId, documentId, encoded.failure, current);
    }
    const diagnostics = singleDocumentSaveDiagnostics(
      capabilities.formatId,
      encoded.diagnostics,
      request.history,
    );

    const targetIssue = existingDnaTargetResult(
      options.formatId,
      options.store,
      documentId,
      current,
    );
    if (targetIssue !== null) return targetIssue;

    const writeIssue = writeStoredBytes(options.store, encoded.bytes);
    if (writeIssue !== null) {
      return finalizeSave(rejectSave(documentId, "invalid", writeIssue, current ?? null));
    }

    remember(documentId, request.document.revision);
    const savePoint: SavePoint = {
      documentId,
      revision: request.document.revision,
      historyFingerprint: null,
      savedAt: options.now(),
      formatId: capabilities.formatId,
    };
    return finalizeSave({
      status: "saved",
      schemaVersion: SCHEMA_VERSION,
      documentId,
      revision: request.document.revision,
      savePoint,
      diagnostics,
    });
  };

  const saveProject = async (request: ProjectSaveRequest): Promise<SaveResult> => {
    const documentId = request.document.documentId;
    const reconciled = reconcileNativePersistence(request.document, request.history, {
      phase: "write",
    });
    const document = reconciled.document;
    const history = reconciled.history;
    const requestHistoryFingerprint = historyFingerprint(history);
    const requestStaleHistoryFingerprint = staleRequestHistoryFingerprint(
      document,
      history,
      requestHistoryFingerprint,
    );
    const stored = readStoredBytes(options.store);
    if (!stored.ok) {
      return finalizeSave(
        rejectSave(
          documentId,
          "invalid",
          [
            diagnostic(
              "repository.read-failed",
              "$",
              `Byte store could not be read: ${stored.message}`,
            ),
          ],
          null,
        ),
      );
    }
    const existingRead = checkExistingProject(
      stored.bytes,
      documentId,
      document.revision,
      requestStaleHistoryFingerprint,
      configuredProjectId,
      currentRevisions,
    );
    if (existingRead.rejection !== null) {
      return existingRead.rejection;
    }
    const existing = existingRead.read?.existing ?? null;
    const projectId = projectIdOf(existing, configuredProjectId);
    const upserted = upsertProjectDocument(
      existing,
      {
        document,
        history,
        savePoint: {
          documentId,
          revision: document.revision,
          historyFingerprint: requestHistoryFingerprint,
          savedAt: options.now(),
          formatId: capabilities.formatId,
        },
      },
      projectId,
      clock,
    );
    if (!upserted.ok) {
      return finalizeSave(
        rejectSave(documentId, "invalid", errorDiagnostics(upserted.diagnostics), null),
      );
    }
    const encoded = writeProjectFile(upserted.value, clock);
    if (!encoded.ok) {
      return finalizeSave(
        rejectSave(documentId, "invalid", errorDiagnostics(encoded.diagnostics), null),
      );
    }
    const writeIssue = writeStoredBytes(options.store, encoded.value);
    if (writeIssue !== null) {
      return finalizeSave(rejectSave(documentId, "invalid", writeIssue, null));
    }
    remember(documentId, document.revision);
    return finalizeSave({
      status: "saved",
      schemaVersion: SCHEMA_VERSION,
      documentId,
      revision: document.revision,
      savePoint: savedPointFor(
        upserted.value,
        documentId,
        document.revision,
        requestHistoryFingerprint,
        options,
        capabilities,
      ),
      diagnostics: [
        ...(existingRead.read?.diagnostics ?? []),
        ...upserted.diagnostics,
        ...encoded.diagnostics,
      ],
    });
  };

  const loadSingleDocument = async (documentId: string): Promise<LoadResult> => {
    if (!bind(documentId)) {
      return finalizeLoad(
        failedLoad(documentId, "not-found", [
          diagnostic(
            "repository.document-not-found",
            "$.documentId",
            `This repository is bound to ${JSON.stringify(boundDocumentId)} and cannot load ${JSON.stringify(documentId)}`,
          ),
        ]),
      );
    }
    const stored = readStoredBytes(options.store);
    if (!stored.ok) {
      return finalizeLoad(
        failedLoad(documentId, "invalid", [
          diagnostic(
            "repository.read-failed",
            "$",
            `Byte store could not be read: ${stored.message}`,
          ),
        ]),
      );
    }
    const bytes = stored.bytes;
    if (bytes === null) {
      return finalizeLoad(
        failedLoad(documentId, "not-found", [
          diagnostic(
            "repository.document-not-found",
            "$.documentId",
            `No bytes are stored for document ${JSON.stringify(documentId)}`,
          ),
        ]),
      );
    }
    const parsed = parseStoredDocument(
      options.formatId,
      bytes,
      documentId,
      options.fastqPhredOffset,
      options.displayName,
    );
    if (!parsed.ok) {
      return finalizeLoad(failedLoad(documentId, "invalid", errorDiagnostics(parsed.diagnostics)));
    }
    const decodedHistory = decodeLoadedHistory(options.formatId, parsed.value, parsed.diagnostics);
    const preserved = preservedNativeLoad(
      options.formatId,
      bytes,
      parsed.value,
      decodedHistory.history,
      decodedHistory.diagnostics,
    );
    const reconciled = reconcileNativePersistence(
      preserved?.document ?? parsed.value,
      preserved?.history ?? decodedHistory.history,
      { phase: "write" },
    );
    const loadedDocument = reconciled.document;
    const loadedHistory = reconciled.history;
    const fingerprint = loadedHistory === null ? null : historyFingerprint(loadedHistory);
    remember(documentId, loadedDocument.revision);
    return finalizeLoad({
      status: "loaded",
      schemaVersion: SCHEMA_VERSION,
      document: loadedDocument,
      history: loadedHistory,
      savePoint: {
        documentId,
        revision: loadedDocument.revision,
        historyFingerprint: fingerprint,
        savedAt: options.now(),
        formatId: capabilities.formatId,
      },
      diagnostics: decodedHistory.diagnostics,
    });
  };

  const loadProject = async (documentId: string): Promise<LoadResult> => {
    const stored = readStoredBytes(options.store);
    if (!stored.ok) {
      return finalizeLoad(
        failedLoad(documentId, "invalid", [
          diagnostic(
            "repository.read-failed",
            "$",
            `Byte store could not be read: ${stored.message}`,
          ),
        ]),
      );
    }
    const bytes = stored.bytes;
    if (bytes === null) {
      return finalizeLoad(
        failedLoad(documentId, "not-found", [
          diagnostic(
            "repository.project-not-found",
            "$",
            "No project container is stored; there is nothing to load",
          ),
        ]),
      );
    }
    const decoded = readProjectFile(bytes);
    if (!decoded.ok) {
      return finalizeLoad(failedLoad(documentId, "invalid", errorDiagnostics(decoded.diagnostics)));
    }
    const record = decoded.value.documents.find(
      (entry) => entry.document.documentId === documentId,
    );
    if (record === undefined) {
      return finalizeLoad(
        failedLoad(documentId, "not-found", [
          diagnostic(
            "repository.document-not-found",
            "$.documentId",
            `Project ${JSON.stringify(decoded.value.manifest.projectId)} has no document ${JSON.stringify(documentId)}`,
          ),
        ]),
      );
    }
    if (isGelDocument(record.document)) {
      return finalizeLoad(
        failedLoad(documentId, "invalid", [
          diagnostic(
            "repository.gel-not-molecule",
            "$.document.kind",
            `Document ${JSON.stringify(documentId)} is a gel analysis document; the molecule repository does not load it`,
          ),
        ]),
      );
    }
    const reconciled = reconcileNativePersistence(record.document, record.history, {
      phase: "read",
    });
    const loadedHistory = reconciled.history;
    const savePoint =
      record.savePoint === null
        ? null
        : reconciled.changed && loadedHistory !== record.history
          ? { ...record.savePoint, historyFingerprint: historyFingerprint(loadedHistory) }
          : record.savePoint;
    remember(documentId, reconciled.document.revision);
    return finalizeLoad({
      status: "loaded",
      schemaVersion: SCHEMA_VERSION,
      document: reconciled.document,
      history: loadedHistory,
      savePoint,
      diagnostics: decoded.diagnostics,
    });
  };

  return {
    capabilities,
    async save(request: SaveRequest): Promise<SaveResult> {
      const parsed = parseSaveRequest(request);
      if (!parsed.ok) {
        return finalizeSave(
          rejectSave(requestDocumentId(request), "invalid", parsed.diagnostics, null),
        );
      }
      const valid = parsed.value;
      const documentId = valid.document.documentId;
      if (options.formatId === FORMAT_IDS.opengeneProject) {
        return saveProject(valid);
      }
      return saveSingleDocument(valid, documentId);
    },
    async load(documentId: string): Promise<LoadResult> {
      if (options.formatId === FORMAT_IDS.opengeneProject) {
        return loadProject(documentId);
      }
      return loadSingleDocument(documentId);
    },
  };
}
