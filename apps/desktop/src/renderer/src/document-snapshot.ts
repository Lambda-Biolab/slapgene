/**
 * Pure snapshot values for the renderer document store: one open document's
 * summary row, the save helpers, the flip status lines and the change check.
 *
 * Nothing here reads the workspace, the bridge or a timer; every function is a
 * value transform over core and adapter values. `document-store.ts` re-exports
 * them so every existing import path keeps working.
 */
import {
  parseHistoryGraph,
  parseMoleculeDocument,
  stableJson,
  withoutActiveDocumentMetadata,
  type AuthorityCheckpoint,
  type Diagnostic,
  type HistoryGraph,
  type MoleculeDocument,
  type MutationOperation,
} from "@slapgene/core";
import type { DocumentWorkspace } from "@slapgene/ove-adapter";
import type {
  DocumentFormatId,
  DocumentSaveResponse,
  HybridizationPolicy,
  SlapGeneBridge,
  RecordInspectionSuccess,
} from "../../shared/ipc";
import type { DocumentPanel } from "./layout";
import { historyFingerprint } from "../../shared/history-fingerprint";
import { sameSaveRefusal, type SaveRefusalExplanation } from "./save-refusal";
import { sameSpans, type SelectionSummary } from "./selection-value";

export interface DocumentSummary {
  readonly documentId: string;
  readonly formatId: DocumentFormatId;
  readonly name: string;
  readonly molecule: MoleculeDocument["molecule"];
  readonly topology: MoleculeDocument["topology"];
  readonly strandedness: MoleculeDocument["strandedness"];
  readonly length: number;
  readonly featureCount: number;
  readonly primerCount: number;
  readonly translationCount: number;
  readonly revision: number;
  readonly savedRevision: number | null;
  /** The project-stored hybridization override, or null for the app default. */
  readonly hybridizationPolicy: HybridizationPolicy | null;
  readonly dirty: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyEvents: number | null;
  /** The parser's `codec.dna.history-not-imported` warning on open, if any. */
  readonly historyWarning?: string;
}

/**
 * The open-time warning for a flat `.dna` that retains a History packet the
 * load path did not import. The format parser and native reader own the
 * decision and messages; the renderer only carries the first legacy warning
 * plus any precise native refusal into the existing status/History surfaces.
 */
export function historyNotImportedMessage(diagnostics: readonly Diagnostic[]): string | null {
  const warning = diagnostics.find((entry) => entry.code === "codec.dna.history-not-imported");
  const native = diagnostics.find(
    (entry) => entry.severity === "error" && entry.code.startsWith("codec.history.native-"),
  );
  if (warning !== undefined && native !== undefined) {
    return `${warning.message} (${native.message})`;
  }
  return warning?.message ?? native?.message ?? null;
}

/**
 * True for a native reader warning or for a parser warning produced while
 * decoding a node snapshot, which the reader anchors under its `.snapshot`
 * path. Ordinary flat-document parser warnings are not History limitations.
 */
function isHistoryLimitationWarning(entry: Diagnostic): boolean {
  return (
    entry.severity === "warning" &&
    (entry.code.startsWith("codec.history.native-") || entry.path.split(".").includes("snapshot"))
  );
}

const SNAPSHOT_LIMITATION_CODES: ReadonlySet<string> = new Set([
  "codec.history.native-snapshot-unavailable",
  "codec.history.native-snapshot-mismatch",
]);
const SNAPSHOT_LIMITATION_NOTICE = "Some history snapshots are unavailable or mismatched";

/**
 * Concise StatusBar limitation for a validated History graph that carries
 * native reader warnings (derived revisions, unavailable snapshots or
 * preserved unknown information) or snapshot parser warnings. A single
 * warning keeps its exact message. With several distinct warnings, unavailable
 * or mismatched snapshots lead with a short notice so a long derived-revision
 * message cannot push them out of the clipped status row, and every distinct
 * message stays available after it. An absent graph or no matching warning
 * returns null.
 */
export function historyLoadedWithLimitationsMessage(
  diagnostics: readonly Diagnostic[],
): string | null {
  const warnings = diagnostics.filter(isHistoryLimitationWarning);
  const messages = [...new Set(warnings.map((entry) => entry.message))];
  const [first, ...rest] = messages;
  if (first === undefined) return null;
  if (rest.length === 0) return `History loaded with limitations: ${first}`;
  const notice = warnings.some((entry) => SNAPSHOT_LIMITATION_CODES.has(entry.code))
    ? `${SNAPSHOT_LIMITATION_NOTICE}; `
    : "";
  return `History loaded with limitations: ${notice}${messages.join("; ")}`;
}

export interface DocumentShellSnapshot {
  readonly status: "idle" | "error";
  readonly message: string | null;
  readonly busy: boolean;
  readonly documents: readonly DocumentSummary[];
  readonly activeDocumentId: string | null;
  readonly activePanel: DocumentPanel;
  readonly selection: SelectionSummary;
  /** Increments when the authority/workspace pair is rebuilt. */
  readonly generation: number;
  /**
   * A multi-record file the user chose in Open. The record chooser renders it;
   * closing the chooser discards it without opening anything.
   */
  readonly inspection: RecordInspectionSuccess | null;
  /**
   * A native History save refusal explained for the accessible notice. Null or
   * absent for ordinary save outcomes and recoverable status messages.
   */
  readonly saveRefusal?: SaveRefusalExplanation | null;
}

export interface DocumentRuntime {
  readonly token: string;
  /** Updated by Save As when the session's format changes. */
  formatId: DocumentFormatId;
  savedRevision: number | null;
  savedHistoryFingerprint: string | null;
  /** Avoid re-hashing an immutable authority graph on selection-only refreshes. */
  historyFingerprintCache?: {
    readonly graph: HistoryGraph | null;
    readonly fingerprint: string | null;
  };
  /** Set from the project record on open and updated by a policy write. */
  hybridizationPolicy?: HybridizationPolicy | null;
  /** Carried from the parser's open diagnostic for a retained opaque packet. */
  historyWarning?: string;
}

/** One document seeded into an authority rebuild, with its History when known. */
export interface DocumentSeed {
  readonly document: MoleculeDocument;
  readonly history?: HistoryGraph | null;
}

/**
 * One Flip / Reverse Complement outcome. `annotationWarnings` is how many
 * non-error diagnostics the core apply reported; a clean whole-document flip
 * mirrors every annotation faithfully and reports zero warnings, so the status
 * bar never calls a mirrored annotation an "adjustment". `message` is the exact
 * text published to the status bar. A refusal keeps the authority's own
 * diagnostic code in `refusal`.
 */
export type ReverseComplementWriteResult =
  | {
      readonly ok: true;
      readonly length: number;
      readonly annotationWarnings: number;
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly code: "no-document" | "not-dna" | "refused";
      readonly refusal: string | null;
      readonly message: string;
    };

/** The success line for a flip: the new length and its annotation warnings. */
export function reverseComplementSuccess(
  document: MoleculeDocument,
  result: ReturnType<DocumentWorkspace["submitOperation"]> & { readonly status: "accepted" },
): ReverseComplementWriteResult {
  const warnings = result.diagnostics.filter(
    (diagnostic) => diagnostic.severity !== "error",
  ).length;
  const length = result.document.residues.length;
  return {
    ok: true,
    length,
    annotationWarnings: warnings,
    message:
      `Reversed complement of ${document.name}: ${String(length)} bp; ` +
      `${String(warnings)} annotation warning${warnings === 1 ? "" : "s"}`,
  };
}

/** The refusal a flip keeps, with the authority's own code when it has one. */
export function reverseComplementFailure(
  result: ReturnType<DocumentWorkspace["submitOperation"]>,
): ReverseComplementWriteResult {
  const error =
    result.diagnostics.find((diagnostic) => diagnostic.severity === "error") ??
    result.diagnostics[0];
  return {
    ok: false,
    code: "refused",
    refusal: error?.code ?? null,
    message: error?.message ?? "The document authority refused the reverse complement",
  };
}

/** Every annotation id the command actually carries. */
export function annotationIdOf(operation: MutationOperation): string {
  if ("primer" in operation) return operation.primer.id;
  if ("feature" in operation) return operation.feature.id;
  if ("translation" in operation) return operation.translation.id;
  if ("primerId" in operation) return operation.primerId;
  if ("featureId" in operation) return operation.featureId;
  if ("translationId" in operation) return operation.translationId;
  return "";
}

function fingerprintForHistory(
  runtime: DocumentRuntime | undefined,
  history: HistoryGraph | null,
): string | null {
  const cached = runtime?.historyFingerprintCache;
  if (cached?.graph === history) return cached.fingerprint;
  const fingerprint = historyFingerprint(history);
  if (runtime !== undefined) runtime.historyFingerprintCache = { graph: history, fingerprint };
  return fingerprint;
}

/**
 * History fingerprints only affect dirty state for projects. Flat formats do
 * not persist History, so they must not validate and hash a new graph on every
 * refresh.
 */
function summaryHistoryFingerprint(
  runtime: DocumentRuntime | undefined,
  history: HistoryGraph | null,
): string | null {
  return runtime?.formatId === "opengene-project" ? fingerprintForHistory(runtime, history) : null;
}

function dirtyForDocumentSummary(
  document: MoleculeDocument,
  runtime: DocumentRuntime | undefined,
  fingerprint: string | null,
): boolean {
  return !documentIsClean(
    "save",
    runtime?.savedRevision ?? null,
    document.revision,
    runtime?.savedHistoryFingerprint ?? null,
    fingerprint,
    runtime?.formatId === "opengene-project",
  );
}

function historyWarningField(runtime: DocumentRuntime | undefined): {
  readonly historyWarning?: string;
} {
  const warning = runtime?.historyWarning;
  return warning === undefined ? {} : { historyWarning: warning };
}

/** One open document's summary row, with its dirty state from the runtime. */
export function documentSummary(
  workspace: DocumentWorkspace,
  entry: {
    readonly documentId: string;
    readonly canUndo: boolean;
    readonly canRedo: boolean;
    readonly historyEvents: number | null;
  },
  runtimes: ReadonlyMap<string, DocumentRuntime>,
): DocumentSummary {
  const document = workspace.document(entry.documentId);
  const runtime = runtimes.get(entry.documentId);
  const savedRevision = runtime?.savedRevision ?? null;
  const history = workspace.history(entry.documentId);
  const fingerprint = summaryHistoryFingerprint(runtime, history);
  return {
    documentId: entry.documentId,
    formatId: runtime?.formatId ?? "genbank",
    name: document.name,
    molecule: document.molecule,
    topology: document.topology,
    strandedness: document.strandedness,
    length: document.residues.length,
    featureCount: document.features.length,
    primerCount: document.primers.length,
    translationCount: document.translations.length,
    revision: document.revision,
    savedRevision,
    hybridizationPolicy: runtime?.hybridizationPolicy ?? null,
    dirty: dirtyForDocumentSummary(document, runtime, fingerprint),
    canUndo: entry.canUndo,
    canRedo: entry.canRedo,
    historyEvents: history?.events.length ?? entry.historyEvents,
    ...historyWarningField(runtime),
  };
}

/** True when a plain Save has nothing to write. */
export function documentIsClean(
  mode: "save" | "save-as",
  savedRevision: number | null,
  revision: number,
  savedHistoryFingerprint: string | null = null,
  currentHistoryFingerprint: string | null = null,
  tracksHistory = false,
): boolean {
  return (
    mode === "save" &&
    savedRevision !== null &&
    revision === savedRevision &&
    (!tracksHistory || savedHistoryFingerprint === currentHistoryFingerprint)
  );
}

/** One successful save response's optional reconciled canonical state. */
export type ReconciledSaveRead =
  | { readonly kind: "absent" }
  | {
      readonly kind: "accepted";
      readonly document: MoleculeDocument;
      readonly history: HistoryGraph | null;
    }
  | { readonly kind: "invalid"; readonly message: string };

function invalidReconciledSave(message: string): ReconciledSaveRead {
  return { kind: "invalid", message };
}

type ReconciledParse<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly message: string };

function parseReconciledDocument(
  value: unknown,
  expectedDocumentId: string,
  revision: number,
): ReconciledParse<MoleculeDocument> {
  const parsed = parseMoleculeDocument(value);
  if (!parsed.ok) {
    return { ok: false, message: "The saved document returned by Main was invalid" };
  }
  if (parsed.value.documentId !== expectedDocumentId || parsed.value.revision !== revision) {
    return {
      ok: false,
      message: "The saved document returned by Main did not match the saved revision",
    };
  }
  return { ok: true, value: parsed.value };
}

function parseReconciledHistory(
  value: unknown,
  expectedDocumentId: string,
  fingerprint: string | null,
  document: MoleculeDocument,
): ReconciledParse<HistoryGraph | null> {
  if (value === null) {
    return historyFingerprint(null) === fingerprint
      ? { ok: true, value: null }
      : { ok: false, message: "The saved History returned by Main did not match the fingerprint" };
  }
  const parsed = parseHistoryGraph(value);
  if (!parsed.ok) {
    return { ok: false, message: "The saved History returned by Main was invalid" };
  }
  if (parsed.value.documentId !== expectedDocumentId) {
    return {
      ok: false,
      message: "The saved History returned by Main did not match the document",
    };
  }
  if (historyFingerprint(parsed.value) !== fingerprint) {
    return {
      ok: false,
      message: "The saved History returned by Main did not match the saved fingerprint",
    };
  }
  const current = parsed.value.states.find(
    (state) => state.stateId === parsed.value.currentStateId,
  );
  if (current?.kind !== "snapshot" || current.availability !== "available") {
    return {
      ok: false,
      message: "The saved History returned by Main did not expose the saved document",
    };
  }
  if (stableJson(current.document) !== stableJson(document)) {
    return {
      ok: false,
      message: "The saved History returned by Main did not match the saved document",
    };
  }
  return { ok: true, value: parsed.value };
}

/**
 * Validate the optional reconciled document/History Main returns when a project
 * save changed the payload. Absent means an ordinary save; malformed or
 * mismatched state is refused before any renderer state changes.
 */
export function readReconciledSave(
  response: Extract<DocumentSaveResponse, { readonly ok: true }>,
  expectedDocumentId: string,
): ReconciledSaveRead {
  const reconciled: unknown = response.reconciled;
  if (reconciled === undefined) return { kind: "absent" };
  if (typeof reconciled !== "object" || reconciled === null || Array.isArray(reconciled)) {
    return invalidReconciledSave("The saved state returned by Main was malformed");
  }
  const record = reconciled as Record<string, unknown>;
  const document = parseReconciledDocument(
    record["document"],
    expectedDocumentId,
    response.revision,
  );
  if (!document.ok) return invalidReconciledSave(document.message);
  const history = parseReconciledHistory(
    record["history"],
    expectedDocumentId,
    response.savedHistoryFingerprint,
    document.value,
  );
  if (!history.ok) return invalidReconciledSave(history.message);
  return { kind: "accepted", document: document.value, history: history.value };
}

/** Strip active-document metadata from one auxiliary History graph. */
function sanitizedAdoptionHistory(
  history: HistoryGraph | null,
  document: MoleculeDocument,
): HistoryGraph | null {
  if (history === null) return null;
  let changed = false;
  const states = history.states.map((state) => {
    if (state.kind !== "snapshot" || state.availability !== "available") return state;
    const nextDocument =
      state.stateId === history.currentStateId
        ? document
        : withoutActiveDocumentMetadata(state.document);
    if (nextDocument === state.document) return state;
    changed = true;
    return { ...state, document: nextDocument };
  });
  return changed ? { ...history, states } : history;
}

/**
 * Rewrite one document's authority checkpoint entry with Main's canonical
 * reconciled document and History, stripping active native metadata from its
 * undo/redo snapshots and History-management graphs so no stale raw native
 * state survives adoption. Every other document entry is preserved.
 */
export function reconciledAuthorityCheckpoint(
  checkpoint: AuthorityCheckpoint,
  documentId: string,
  document: MoleculeDocument,
  history: HistoryGraph | null,
): AuthorityCheckpoint {
  return {
    ...checkpoint,
    documents: checkpoint.documents.map((entry) => {
      if (entry.document.documentId !== documentId) return entry;
      return {
        ...entry,
        document,
        history,
        undo: entry.undo.map((previous) => withoutActiveDocumentMetadata(previous)),
        redo: entry.redo.map((previous) => withoutActiveDocumentMetadata(previous)),
        managementUndo: entry.managementUndo.map((item) => ({
          ...item,
          history: sanitizedAdoptionHistory(item.history, document),
        })),
        managementRedo: entry.managementRedo.map((item) => ({
          ...item,
          history: sanitizedAdoptionHistory(item.history, document),
        })),
      };
    }),
  };
}

/** Write the document through the bridge, choosing the save channel by mode. */
export async function saveRequest(
  mode: "save" | "save-as",
  bridge: SlapGeneBridge,
  payload: Parameters<SlapGeneBridge["saveDocument"]>[0],
): Promise<Awaited<ReturnType<SlapGeneBridge["saveDocument"]>>> {
  if (mode === "save") return bridge.saveDocument(payload);
  return bridge.saveDocumentAs(payload);
}

function sameSnapshotChrome(left: DocumentShellSnapshot, right: DocumentShellSnapshot): boolean {
  if (left.status !== right.status) return false;
  if (left.message !== right.message) return false;
  if (left.busy !== right.busy) return false;
  if (left.activeDocumentId !== right.activeDocumentId) return false;
  if (left.activePanel !== right.activePanel) return false;
  if (left.generation !== right.generation) return false;
  return sameSaveRefusal(left.saveRefusal, right.saveRefusal);
}

function sameSnapshotSelection(left: DocumentShellSnapshot, right: DocumentShellSnapshot): boolean {
  if (left.documents.length !== right.documents.length) return false;
  if (left.selection.caret !== right.selection.caret) return false;
  return sameSpans(left.selection.spans, right.selection.spans);
}

export function sameSnapshot(left: DocumentShellSnapshot, right: DocumentShellSnapshot): boolean {
  if (!sameSnapshotChrome(left, right)) return false;
  if (!sameSnapshotSelection(left, right)) return false;
  return left.documents.every((document, index) => {
    const candidate = right.documents[index];
    return candidate !== undefined && JSON.stringify(document) === JSON.stringify(candidate);
  });
}
