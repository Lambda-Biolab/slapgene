/**
 * Typed contract shared by the sandboxed preload bridge and the main process.
 * Keep this file free of Electron, Node and DOM runtime imports: it is
 * typechecked by the node, preload and renderer projects, and the preload
 * bundle must contain nothing except `require("electron")`.
 *
 * Only types from `@slapgene/core` are imported, and with `import type` so they
 * are erased from every emitted bundle. Core owns the canonical document and
 * History shapes; the main process validates every payload again before use.
 */
import type {
  Diagnostic,
  Feature,
  GelBuffer,
  GelDocument,
  GelLane,
  HistoryGraph,
  JsonObject,
  MoleculeDocument,
  MoleculeType,
  Primer,
  ProvenanceRecord,
  RepositoryCapabilities,
  Translation,
} from "@slapgene/core";
import type { DisplayViewOptions } from "./view-options";
import { DEFAULT_ASSEMBLY_SETTINGS, type AssemblySettings } from "./assembly-settings";
import { DEFAULT_GOLDEN_GATE_SETTINGS, type GoldenGateSettings } from "./golden-gate-settings";
import {
  DEFAULT_HYBRIDIZATION_SETTINGS,
  type HybridizationPolicy,
  type HybridizationSettings,
} from "./hybridization";

export type { GoldenGateEnzymeName, GoldenGateSettings } from "./golden-gate-settings";
export {
  DEFAULT_GOLDEN_GATE_SETTINGS,
  GOLDEN_GATE_SETTINGS_ENZYME_NAMES,
  goldenGateSettingsEqual,
  goldenGateSettingsProblem,
  readGoldenGateSettings,
} from "./golden-gate-settings";

export type {
  AssemblyOverlapMode,
  AssemblySettings,
  AssemblySettingsField,
} from "./assembly-settings";
export {
  ASSEMBLY_OVERLAP_MODES,
  ASSEMBLY_SETTINGS_LIMITS,
  DEFAULT_ASSEMBLY_SETTINGS,
  assemblySettingsEqual,
  isAssemblyOverlapMode,
  readAssemblySettings,
} from "./assembly-settings";
export type {
  HybridizationAnchoring,
  HybridizationMismatchPolicy,
  HybridizationPolicy,
  HybridizationSettings,
} from "./hybridization";
export {
  DEFAULT_HYBRIDIZATION_POLICY,
  DEFAULT_HYBRIDIZATION_SETTINGS,
  DEFAULT_LARGE_TEMPLATE_THRESHOLD_BASES,
  HYBRIDIZATION_ANCHORINGS,
  HYBRIDIZATION_MISMATCH_POLICIES,
  HYBRIDIZATION_POLICY_LIMITS,
  effectiveHybridizationPolicy,
  hybridizationPolicyEquals,
  hybridizationSettingsWithPolicy,
  isHybridizationAnchoring,
  isHybridizationMismatchPolicy,
  readHybridizationPolicy,
} from "./hybridization";

export const SHELL_INFO_CHANNEL = "slapgene:shell-info" as const;

/**
 * One channel per document operation. The renderer never sends or receives a
 * filesystem path; the main process owns the only documentId-to-path mapping.
 */
export const DOCUMENT_CHANNELS = Object.freeze({
  create: "slapgene:document-create",
  open: "slapgene:document-open",
  /**
   * A file handed to the preload by an OS drag/drop. The payload carries an
   * absolute path because the sandboxed preload resolves the dropped DOM `File`
   * with `webUtils.getPathForFile`; it is a trusted, bounded channel and never
   * returns the path to the renderer.
   */
  openDroppedFile: "slapgene:document-open-dropped-file",
  save: "slapgene:document-save",
  saveAs: "slapgene:document-save-as",
  export: "slapgene:document-export",
  autosave: "slapgene:document-autosave",
  recoveryList: "slapgene:recovery-list",
  recoveryRestore: "slapgene:recovery-restore",
  recoveryDiscard: "slapgene:recovery-discard",
  close: "slapgene:document-close",
  inspect: "slapgene:document-inspect",
  openRecords: "slapgene:document-open-records",
  registerRecoveredAncestor: "slapgene:document-register-recovered-ancestor",
  setHybridization: "slapgene:document-set-hybridization",
} as const);

/**
 * OS-open handshake. Main owns the queued filesystem paths; the renderer only
 * receives an opaque request id after it acknowledges that it is subscribed,
 * then asks Main to open that pending request through the document service.
 */
export const OS_OPEN_CHANNELS = Object.freeze({
  requested: "slapgene:os-open-requested",
  ready: "slapgene:os-open-ready",
  open: "slapgene:os-open-file",
} as const);

/**
 * Plain-text exports that are not document formats. The renderer builds the
 * text; the main process owns the save dialog and the write.
 */
export const CRISPR_CHANNELS = Object.freeze({
  exportTsv: "slapgene:crispr-export-tsv",
} as const);

/**
 * Feature import reads an annotation track (GFF3 or BED) in the main process
 * and returns core `Feature` values grouped by the target document. The
 * renderer submits the resulting groups as document commands; it never reads
 * the track file and never converts a coordinate.
 */
export const FEATURE_CHANNELS = Object.freeze({
  import: "slapgene:feature-import",
} as const);

/**
 * Gel analysis documents are a separate kind with their own create/save
 * channels. The molecule save payload stays unchanged, so no molecule path
 * learns about the union. A gel is persisted only inside an `.sdna`
 * project container; a standalone `.gel` path is refused by name.
 */
export const GEL_CHANNELS = Object.freeze({
  create: "slapgene:gel-create",
  save: "slapgene:gel-save",
  saveAs: "slapgene:gel-save-as",
} as const);

/** Gel fragment-list export is a separate bounded channel, not a gel save. */
export const GEL_EXPORT_CHANNELS = Object.freeze({
  fragments: "slapgene:gel-export-fragments",
} as const);

/**
 * Tabular feature export is not a document format: the renderer produces the
 * exact text, and main only chooses the path and writes it. The channel carries
 * a base file name and bounded text; no filesystem path crosses IPC.
 */
export const FEATURE_EXPORT_CHANNELS = Object.freeze({
  write: "slapgene:feature-export-write",
} as const);

/**
 * A primer order is tabular text, not a document format: the renderer builds the
 * exact rows, and main only chooses the path and writes them. The channel
 * carries a base file name and bounded text; no filesystem path crosses IPC.
 */
export const PRIMER_EXPORT_CHANNELS = Object.freeze({
  write: "slapgene:primer-export-write",
} as const);

export const BATCH_CHANNELS = Object.freeze({
  plan: "slapgene:batch-plan",
  run: "slapgene:batch-run",
  planHistoryTrim: "slapgene:batch-history-trim-plan",
  saveSelectedHistoryTrim: "slapgene:batch-history-trim-save-selected",
} as const);

export const COLLECTION_CHANNELS = Object.freeze({
  list: "slapgene:collection-list",
  addCurrent: "slapgene:collection-add-current",
  remove: "slapgene:collection-remove",
  open: "slapgene:collection-open",
} as const);

export const RECENT_CHANNELS = Object.freeze({
  list: "slapgene:recent-list",
  open: "slapgene:recent-open",
} as const);

/**
 * The primer database lives in the main process. Listing and every mutation
 * return path-free entries; import/export choose their path in main.
 */
export const PRIMER_LIBRARY_CHANNELS = Object.freeze({
  list: "slapgene:primer-library-list",
  add: "slapgene:primer-library-add",
  update: "slapgene:primer-library-update",
  remove: "slapgene:primer-library-remove",
  importDocument: "slapgene:primer-library-import-document",
  importCsv: "slapgene:primer-library-import-csv",
  exportCsv: "slapgene:primer-library-export-csv",
} as const);

/**
 * Application preferences live in one validated settings file owned by main.
 * Reads and writes return values only; the renderer never receives the path.
 */
export const SETTINGS_CHANNELS = Object.freeze({
  read: "slapgene:settings-read",
  update: "slapgene:settings-update",
} as const);

/**
 * The macOS native menu mirror. The renderer owns the command menu model and
 * sends the current availability tree; main rebuilds the application menu from
 * it and routes a clicked command back by action id. Only labels, ids and
 * whitelisted action strings cross the channel, never filesystem paths.
 */
export const MENU_CHANNELS = Object.freeze({
  update: "slapgene:menu-update",
  action: "slapgene:menu-action",
} as const);

export interface NativeMenuCommandItem {
  readonly kind: "command";
  readonly id: string;
  readonly label: string;
  readonly action: string;
  readonly enabled: boolean;
}

export interface NativeMenuUnavailableItem {
  readonly kind: "unavailable";
  readonly id: string;
  readonly label: string;
}

export interface NativeMenuSubmenuItem {
  readonly kind: "submenu";
  readonly id: string;
  readonly label: string;
  readonly items: readonly NativeMenuItem[];
}

export type NativeMenuItem =
  | NativeMenuCommandItem
  | NativeMenuUnavailableItem
  | NativeMenuSubmenuItem;

export interface NativeMenuDefinition {
  readonly id: string;
  readonly label: string;
  readonly items: readonly NativeMenuItem[];
}

/**
 * Appearance is the one setting whose runtime effect lives outside the settings
 * file: the main process owns the OS signal and pushes each resolved theme down
 * this channel so the renderer never has to poll. The channel carries values
 * only (two literals), never a path.
 *
 * `applied` is the acknowledgement in the other direction: the renderer reports
 * the theme it actually applied, and main only shows the window once that
 * matches the theme it resolved. A window is therefore never shown with a theme
 * the renderer has not applied.
 */
export const THEME_CHANNELS = Object.freeze({
  changed: "slapgene:theme-changed",
  applied: "slapgene:theme-applied",
} as const);

/**
 * Interception of the whole Electron window close. Main owns the one pending
 * close attempt and sends an opaque correlation id to the trusted renderer; the
 * renderer answers only through the confirm channel after resolving every open
 * document. Neither channel carries a filesystem path or document session token.
 */
export const WINDOW_CLOSE_CHANNELS = Object.freeze({
  request: "slapgene:window-close-request",
  confirm: "slapgene:window-close-confirm",
} as const);

export type WindowCloseDecision = "allow" | "cancel";

export interface WindowCloseRequest {
  readonly requestId: string;
}

export interface WindowCloseConfirmationPayload {
  readonly requestId: string;
  readonly decision: WindowCloseDecision;
}

export type WindowCloseConfirmationResponse = OperationSuccess | DocumentRefusal;

/**
 * The resolved theme reaches the renderer before the first paint through the
 * preload, so it is a `process.argv` argument rather than a request: a round
 * trip would let a light surface paint first. The value that follows the prefix
 * is one of the two `ResolvedTheme` literals.
 */
export const THEME_STARTUP_ARGUMENT = "--slapgene-theme=" as const;

/**
 * Sanger traces are read-only analysis inputs, not documents. Main chooses the
 * file, bounds it, and returns its bytes and base name; the renderer decodes
 * them with the science trace reader. No filesystem path crosses the bridge and
 * no documentId is minted.
 */
export const TRACE_CHANNELS = Object.freeze({
  import: "slapgene:trace-import",
} as const);

/**
 * Named enzyme set files are text, not documents. Main chooses the path, bounds
 * the file and returns path-free values; the renderer owns the set model and
 * never receives a filesystem path.
 */
export const ENZYME_SET_CHANNELS = Object.freeze({
  export: "slapgene:enzyme-set-export",
  import: "slapgene:enzyme-set-import",
} as const);

/**
 * The narrow clipboard pair. Dialogs write a single value through `writeText`;
 * the document editor writes a residue range and reads text for Paste. Neither
 * command takes a path or a selection, and both are gated by the same sender
 * policy as every other channel.
 */
export const CLIPBOARD_CHANNELS = Object.freeze({
  writeText: "slapgene:clipboard-write-text",
  readText: "slapgene:clipboard-read-text",
} as const);

export interface ClipboardWritePayload {
  readonly text: string;
}

export type ClipboardWriteResponse =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "clipboard.invalid-text" | "clipboard.failed";
      readonly message: string;
    };

export type ClipboardReadResponse =
  | { readonly ok: true; readonly text: string }
  | {
      readonly ok: false;
      readonly code: "clipboard.failed" | "clipboard.too-large";
      readonly message: string;
    };

/**
 * Longest clipboard text either direction accepts, in code units. The bound is
 * below the core residue limit, so an oversized system clipboard is refused in
 * the main process instead of being cloned into the renderer and then rejected
 * after allocation.
 */
export const CLIPBOARD_TEXT_LIMIT = 100_000;

/** Shape a clipboard read for the renderer, refusing oversized text by name. */
export function clipboardReadResponse(text: string): ClipboardReadResponse {
  if (text.length > CLIPBOARD_TEXT_LIMIT) {
    return {
      ok: false,
      code: "clipboard.too-large",
      message: `Clipboard text is ${String(text.length)} characters; the editor accepts at most ${String(CLIPBOARD_TEXT_LIMIT)}`,
    };
  }
  return { ok: true, text };
}

/**
 * History text and printing are derived in the renderer from the canonical
 * graph. Main owns the save dialog, the path, the UTF-8/PDF write and the
 * isolated print context. No path crosses the bridge and no document revision
 * changes. Printing is History-specific: the global File menu item stays
 * unavailable.
 */
export const HISTORY_CHANNELS = Object.freeze({
  exportText: "slapgene:history-export-text",
  print: "slapgene:history-print",
} as const);

export interface HistoryExportPayload {
  readonly text: string;
  /** Opaque active-session token; protects the History source from aliased overwrite. */
  readonly documentId?: string;
}

type GuardedWriteRefusalReason =
  | "target-missing"
  | "target-changed"
  | "target-present"
  | "target-unreadable"
  | "target-invalid"
  | "target-aliased"
  | "identity-unavailable"
  | "unsupported-commit"
  | "write-busy"
  | "write-failed"
  | "commit-uncertain";

export type HistoryExportResponse =
  | { readonly ok: true; readonly characters: number }
  | {
      readonly ok: false;
      readonly code: "history.invalid-text" | "history.cancelled" | "history.write-failed";
      readonly message: string;
      readonly reason?: GuardedWriteRefusalReason;
    };

export interface HistoryPrintPayload {
  readonly html: string;
  readonly mode: "print" | "pdf";
  /** Opaque active-session token; protects the History source from aliased overwrite. */
  readonly documentId?: string;
}

export type HistoryPrintResponse =
  | { readonly ok: true; readonly mode: "print"; readonly characters: number }
  | { readonly ok: true; readonly mode: "pdf"; readonly bytes: number }
  | {
      readonly ok: false;
      readonly code:
        | "history.invalid-print"
        | "history.print-unavailable"
        | "history.print-cancelled"
        | "history.print-failed"
        | "history.pdf-cancelled"
        | "history.pdf-failed"
        | "history.pdf-write-failed";
      readonly message: string;
      readonly reason?: GuardedWriteRefusalReason;
    };

/**
 * The licence inventory is read-only documentation shipped with the artifact.
 * Main reads the committed files from the bundled resources (or the checkout in
 * development) and returns their text; the renderer parses and joins them. No
 * filesystem path crosses the bridge.
 */
export const LICENCE_CHANNELS = Object.freeze({
  read: "slapgene:licence-data",
} as const);

export const LICENCE_SOURCE_IDS = ["npm", "ove"] as const;

export type LicenceSourceId = (typeof LICENCE_SOURCE_IDS)[number];

/** The `Source` column value each inventory is identified by. */
export const LICENCE_SOURCE_LABELS: Readonly<Record<LicenceSourceId, string>> = Object.freeze({
  npm: "package-lock.json",
  ove: "package-lock.json (OVE workspaces)",
});

export interface LicenceInventorySource {
  readonly id: LicenceSourceId;
  /** The lockfile or submodule the inventory describes, e.g. `uv.lock`. */
  readonly source: string;
  readonly text: string;
}

export interface LicenceInventorySuccess {
  readonly ok: true;
  /** The generated `third-party-notices.md` markdown. */
  readonly notices: string;
  /** The project `LICENSE` text (Apache-2.0). */
  readonly projectLicence: string;
  readonly sources: readonly LicenceInventorySource[];
}

export type LicenceInventoryResponse = LicenceInventorySuccess | DocumentRefusal;

export type DocumentChannel = (typeof DOCUMENT_CHANNELS)[keyof typeof DOCUMENT_CHANNELS];

export const DOCUMENT_FORMAT_IDS = Object.freeze({
  snapgeneDna: "snapgene-dna",
  genbank: "genbank",
  fasta: "fasta",
  fastq: "fastq",
  embl: "embl",
  plainText: "plain-text",
  opengeneProject: "opengene-project",
} as const);

export type DocumentFormatId = (typeof DOCUMENT_FORMAT_IDS)[keyof typeof DOCUMENT_FORMAT_IDS];

const DOCUMENT_FORMAT_ID_VALUES: readonly string[] = Object.values(DOCUMENT_FORMAT_IDS);

export function isDocumentFormatId(value: unknown): value is DocumentFormatId {
  return typeof value === "string" && DOCUMENT_FORMAT_ID_VALUES.includes(value);
}

type RecoveryAction = "promote" | "discard" | "refuse";

export type RecoveryReason =
  | "no-journal"
  | "invalid-journal"
  | "document-mismatch"
  | "already-saved"
  | "superseded"
  | "target-missing"
  | "target-unreadable"
  | "target-invalid"
  | "target-changed"
  | "newer-unsaved";

export interface ShellSecurityPosture {
  readonly contextIsolation: true;
  readonly sandbox: true;
  readonly nodeIntegration: false;
  readonly networkDenied: true;
  readonly telemetry: false;
}

export interface ShellInfo {
  readonly name: string;
  readonly version: string;
  readonly buildId: string;
  readonly platform: string;
  readonly runtime: {
    readonly electron: string;
    readonly chrome: string;
    readonly node: string;
  };
  readonly security: ShellSecurityPosture;
}

/** The only document state the renderer may hold. It carries no path. */
export interface DocumentDescriptor {
  /** Opaque main-process session token; never a filesystem path. */
  readonly documentId: string;
  readonly formatId: DocumentFormatId;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
  /** Revision last durably saved to disk, or null for a new document. */
  readonly savedRevision: number | null;
  /** Canonical v2 History fingerprint last observed saved, or null for none. */
  readonly savedHistoryFingerprint: string | null;
  /** True when the state came from a recovery journal, not the saved file. */
  readonly recovered: boolean;
  /**
   * The document's stored hybridization override, or null for the application
   * default. Only an `.sdna` project can carry one.
   */
  readonly hybridizationPolicy?: HybridizationPolicy | null;
  readonly diagnostics: readonly Diagnostic[];
}

export interface DocumentSavePayload {
  readonly documentId: string;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
}

/**
 * Register an independent, pathless recovered-ancestor session. The recovered
 * document and its v2 History are validated together by core before any
 * session exists; Main mints only the opaque session token.
 */
export interface RegisterRecoveredAncestorPayload {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
}

/**
 * A new document, described by the values the user typed or a science product
 * produced. There is no path, no document id and no revision here: the main
 * process mints both identities and always starts a new document at revision 0.
 * The optional annotation arrays are the user's own content, never a renderer
 * copy of a document that is already open.
 */
export interface CreateDocumentPayload {
  readonly name: string;
  readonly molecule: MoleculeType;
  readonly topology: "linear" | "circular";
  readonly residues: string;
  readonly features?: readonly Feature[];
  readonly primers?: readonly Primer[];
  readonly translations?: readonly Translation[];
  readonly provenance?: readonly ProvenanceRecord[];
  /**
   * The new document's creation History node. A plain create leaves the core
   * root event untouched (`Initial`, no parameters); a workflow-created product
   * names its provenance here so its first History entry is the operation that
   * made it.
   */
  readonly creation?: {
    readonly label: string;
    readonly parameters: JsonObject;
  };
}

/**
 * Export always names the target format explicitly. The save dialog chooses
 * only the path; the extension must match the requested format.
 */
export interface DocumentExportPayload extends DocumentSavePayload {
  readonly formatId: DocumentFormatId;
}

export type BatchCollisionPolicy = "suffix" | "skip" | "fail";

export type BatchEntryAction = "convert" | "skip" | "blocked";
export type BatchEntryOutcome = "converted" | "skipped" | "failed";

type HistoryTrimPlanAction = "trim" | "skip" | "blocked";
type HistoryTrimOutcome = "trimmed" | "skipped" | "failed";

export interface HistoryTrimPlanPayload {
  readonly maxDepth: number;
}

export interface HistoryTrimPlanEntry {
  /** Opaque reference into this one-shot plan, never a path. */
  readonly entryId: string;
  readonly sourceName: string;
  readonly beforeEvents: number | null;
  readonly afterEvents: number | null;
  readonly action: HistoryTrimPlanAction;
  readonly diagnostics: readonly Diagnostic[];
}

interface HistoryTrimPlanSummary {
  readonly total: number;
  readonly trim: number;
  readonly skip: number;
  readonly blocked: number;
}

export interface HistoryTrimPlanSuccess {
  readonly ok: true;
  readonly batchId: string;
  readonly maxDepth: number;
  readonly entries: readonly HistoryTrimPlanEntry[];
  readonly summary: HistoryTrimPlanSummary;
}

export type HistoryTrimPlanResponse = HistoryTrimPlanSuccess | DocumentRefusal;

export interface SaveSelectedHistoryTrimPayload {
  readonly batchId: string;
  readonly entryIds: readonly string[];
}

export interface SaveSelectedHistoryTrimEntry {
  readonly entryId: string;
  readonly sourceName: string;
  readonly outcome: HistoryTrimOutcome;
  readonly diagnostics: readonly Diagnostic[];
}

interface SaveSelectedHistoryTrimSummary {
  readonly total: number;
  readonly trimmed: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface SaveSelectedHistoryTrimSuccess {
  readonly ok: true;
  readonly entries: readonly SaveSelectedHistoryTrimEntry[];
  readonly summary: SaveSelectedHistoryTrimSummary;
}

export type SaveSelectedHistoryTrimResponse = SaveSelectedHistoryTrimSuccess | DocumentRefusal;

export interface BatchPlanPayload {
  readonly sourceFormatId: DocumentFormatId;
  readonly targetFormatId: DocumentFormatId;
  readonly collisionPolicy: BatchCollisionPolicy;
}

export interface BatchPlanEntry {
  /** Base name only; the main process never returns an absolute path. */
  readonly sourceName: string;
  readonly targetName: string;
  readonly action: BatchEntryAction;
  readonly diagnostics: readonly Diagnostic[];
}

export interface BatchPlanSummary {
  readonly total: number;
  readonly convert: number;
  readonly skip: number;
  readonly blocked: number;
}

export interface BatchPlanSuccess {
  readonly ok: true;
  /** Opaque one-shot token for `runBatchConversion`. */
  readonly batchId: string;
  readonly sourceFormatId: DocumentFormatId;
  readonly targetFormatId: DocumentFormatId;
  readonly collisionPolicy: BatchCollisionPolicy;
  readonly entries: readonly BatchPlanEntry[];
  readonly summary: BatchPlanSummary;
}

export type BatchPlanResponse = BatchPlanSuccess | DocumentRefusal;

export interface BatchConvertPayload {
  readonly batchId: string;
}

export interface BatchRunEntry {
  readonly sourceName: string;
  readonly targetName: string;
  readonly outcome: BatchEntryOutcome;
  readonly diagnostics: readonly Diagnostic[];
}

export interface BatchRunSummary {
  readonly total: number;
  readonly converted: number;
  readonly skipped: number;
  readonly failed: number;
}

export interface BatchRunSuccess {
  readonly ok: true;
  readonly entries: readonly BatchRunEntry[];
  readonly summary: BatchRunSummary;
}

export type BatchRunResponse = BatchRunSuccess | DocumentRefusal;

export interface CollectionEntry {
  readonly collectionId: string;
  readonly name: string;
  readonly formatId: DocumentFormatId;
  readonly addedAt: string;
}

export interface CollectionListSuccess {
  readonly ok: true;
  readonly entries: readonly CollectionEntry[];
}

export type CollectionListResponse = CollectionListSuccess | DocumentRefusal;

export interface CollectionIdPayload {
  readonly collectionId: string;
}

export interface RecentEntry {
  readonly recentId: string;
  readonly name: string;
  readonly formatId: DocumentFormatId;
  readonly openedAt: string;
}

export interface RecentListSuccess {
  readonly ok: true;
  readonly entries: readonly RecentEntry[];
}

export type RecentListResponse = RecentListSuccess | DocumentRefusal;

export interface RecentIdPayload {
  readonly recentId: string;
}

export interface DocumentIdPayload {
  readonly documentId: string;
}

/**
 * Longest absolute path the dropped-file channel accepts. The bound keeps an
 * oversized drag payload from being copied into the main process before it can
 * be refused.
 */
export const DROPPED_FILE_PATH_CHARACTER_LIMIT = 4096;

/** The only field the trusted dropped-file channel carries. */
export interface DroppedFilePayload {
  readonly path: string;
}

/**
 * The dropped-file input a renderer passes across the bridge. A DOM `File`
 * satisfies this structurally; naming only the fields here keeps this shared
 * contract compilable in the main process, which has no DOM library. The real
 * `File` never crosses IPC and no bytes or path are exposed back to the page.
 */
export interface DroppedFile {
  readonly name: string;
  readonly size: number;
  readonly type: string;
}

/** An opaque OS-open notification; the filesystem path stays in Main. */
export interface OsOpenRequest {
  readonly requestId: string;
}

/** The only field the renderer may send to resolve one queued OS open. */
export interface OsOpenRequestPayload {
  readonly requestId: string;
}

/** A document-level hybridization override; null restores the app defaults. */
export interface DocumentHybridizationPayload {
  readonly documentId: string;
  readonly policy: HybridizationPolicy | null;
}

export interface RecoveryIdPayload {
  readonly recoveryId: string;
}

export interface RecoveryEntry {
  readonly recoveryId: string;
  readonly documentName: string;
  readonly formatId: DocumentFormatId;
  readonly journalRevision: number;
  readonly savedRevision: number | null;
  readonly createdAt: string;
  readonly action: RecoveryAction;
  readonly reason: RecoveryReason;
}

/**
 * One curated primer from the persistent library. It stores only the fields the
 * SnapGene primer documentation describes as user-entered (name, binding
 * sequence, notes) plus its own identity and timestamps. Length and GC content
 * are display-time derivations, not stored fields.
 */
export interface PrimerLibraryEntry {
  readonly primerId: string;
  readonly name: string;
  readonly sequence: string;
  readonly notes: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PrimerLibraryListSuccess {
  readonly ok: true;
  readonly entries: readonly PrimerLibraryEntry[];
}

export type PrimerLibraryListResponse = PrimerLibraryListSuccess | DocumentRefusal;

export interface PrimerLibraryInput {
  readonly name: string;
  readonly sequence: string;
  readonly notes: string;
}

export interface PrimerLibraryUpdatePayload extends PrimerLibraryInput {
  readonly primerId: string;
}

export interface PrimerLibraryIdPayload {
  readonly primerId: string;
}

export interface PrimerLibraryMutationSuccess {
  readonly ok: true;
  readonly entries: readonly PrimerLibraryEntry[];
}

export type PrimerLibraryMutationResponse = PrimerLibraryMutationSuccess | DocumentRefusal;

export interface PrimerLibraryImportPayload {
  readonly documentId: string;
  readonly primers: readonly Primer[];
}

export interface PrimerLibraryImportSuccess {
  readonly ok: true;
  readonly added: number;
  readonly skipped: number;
  readonly entries: readonly PrimerLibraryEntry[];
}

export type PrimerLibraryImportResponse = PrimerLibraryImportSuccess | DocumentRefusal;

export interface PrimerLibraryExportSuccess {
  readonly ok: true;
  /** Base name only; the absolute path never leaves the main process. */
  readonly fileName: string;
  readonly entryCount: number;
}

export type PrimerLibraryExportResponse = PrimerLibraryExportSuccess | DocumentRefusal;

/**
 * The stored appearance preference. `system` stays `system` on disk: the
 * resolved theme it currently means is derived at runtime and never persisted.
 */
export const THEME_PREFERENCES = Object.freeze(["light", "dark", "system"] as const);

export type ThemePreference = (typeof THEME_PREFERENCES)[number];

/** The appearance actually in effect, after `system` is resolved. */
export type ResolvedTheme = "light" | "dark";

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEME_PREFERENCES as readonly string[]).includes(value);
}

export function isResolvedTheme(value: unknown): value is ResolvedTheme {
  return value === "light" || value === "dark";
}

/**
 * The one resolution rule, shared by the main process and the renderer so the
 * window background, Chromium's own appearance and `html[data-theme]` cannot
 * disagree. `system` is the caller's reading of the OS preference.
 */
export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === "system") return systemPrefersDark ? "dark" : "light";
  return preference;
}

/**
 * What the renderer applies. The preference is carried beside the resolved
 * theme so a surface can name the user's choice without re-reading settings.
 */
export interface ThemeSnapshot {
  readonly preference: ThemePreference;
  readonly resolved: ResolvedTheme;
}

/** The renderer's acknowledgement of the theme it has applied. */
export interface ThemeAppliedPayload {
  readonly theme: ResolvedTheme;
}

export type ThemeAppliedResponse = OperationSuccess | DocumentRefusal;

/**
 * One display preference group. `showInfoPanel` is the shell's own value; the
 * view toggles are applied by the OVE adapter through the panel configuration.
 */
export interface DisplayPreferences extends DisplayViewOptions {
  /** Show the Info panel when a document is opened. */
  readonly showInfoPanel: boolean;
  /**
   * Light, dark or follow the operating system. The renderer applies it and the
   * main process keeps Chromium's own appearance in step with it.
   */
  readonly appearance: ThemePreference;
}

/**
 * The supported preferences are deliberately small: only settings with a real
 * consumer are stored. Unsupported preferences stay visible in the dialog as
 * unavailable, with an owner, and are not part of this shape.
 */
export interface SettingsValues {
  readonly general: {
    /** Apply Chromium full screen when the application window is created. */
    readonly openFilesFullScreen: boolean;
  };
  readonly display: DisplayPreferences;
  /**
   * Named enzyme sets saved from the picker. Stored separately from the
   * session selection so the selection remains per-launch while a set survives
   * a restart. The shape is flat: a set holds enzyme names, never another set.
   */
  readonly enzymeSets: {
    readonly userSets: readonly EnzymeSetEntry[];
  };
  /**
   * Small/large template hybridization policies and the length that selects
   * between them. The Add/Edit Primer dialog reads this one value instead of a
   * hard-coded policy, so analysis survives a restart.
   */
  readonly hybridization: HybridizationSettings;
  /**
   * The assembly wizard's design defaults, seeded into a fresh dialog and
   * written only after a successful Assemble. A document- or selection-derived
   * value is never stored here.
   */
  readonly assembly: AssemblySettings;
  /**
   * Golden Gate preferences: the enabled subset of the nine supported Type IIS
   * enzymes, the enabled default enzyme and whether a simulation chooses the
   * enabled set. An older settings file without this group loads the defaults.
   */
  readonly goldenGate: GoldenGateSettings;
}

/** One named enzyme set; names are unique case-insensitively. */
export interface EnzymeSetEntry {
  readonly name: string;
  readonly enzymes: readonly string[];
}

/** Bounds the settings validator and the picker both enforce. */
export const SETTINGS_ENZYME_SET_LIMITS = Object.freeze({
  maxSets: 20,
  maxNameLength: 60,
  maxEnzymes: 700,
} as const);

export interface SettingsSuccess {
  readonly ok: true;
  readonly settings: SettingsValues;
}

export interface TraceImportSuccess {
  readonly ok: true;
  /** Base name only; the absolute path never leaves the main process. */
  readonly fileName: string;
  /** Whole file as base64. The renderer decodes and parses it. */
  readonly data: string;
}

export type TraceImportResponse = TraceImportSuccess | DocumentRefusal;

export interface EnzymeSetExportPayload {
  /** Suggested base name only; the user chooses the real path in main. */
  readonly fileName: string;
  readonly text: string;
}

export interface EnzymeSetExportSuccess {
  readonly ok: true;
  /** Base name only; the absolute path never leaves the main process. */
  readonly fileName: string;
}

export type EnzymeSetExportResponse = EnzymeSetExportSuccess | DocumentRefusal;

export interface EnzymeSetImportSuccess {
  readonly ok: true;
  readonly fileName: string;
  readonly data: string;
}

export type EnzymeSetImportResponse = EnzymeSetImportSuccess | DocumentRefusal;

export type SettingsResponse = SettingsSuccess | DocumentRefusal;

/** Values applied when no settings file exists or it cannot be read. */
export const DEFAULT_SETTINGS: SettingsValues = Object.freeze({
  general: Object.freeze({ openFilesFullScreen: false }),
  display: Object.freeze({
    showInfoPanel: true,
    showFeatureLabels: true,
    showCutsiteLabels: true,
    showReverseStrand: true,
    // A new install follows the operating system. An existing settings file
    // without the key keeps today's appearance instead (see `settings.ts`).
    appearance: "system",
  }),
  enzymeSets: Object.freeze({ userSets: Object.freeze([]) }),
  hybridization: DEFAULT_HYBRIDIZATION_SETTINGS,
  assembly: DEFAULT_ASSEMBLY_SETTINGS,
  goldenGate: DEFAULT_GOLDEN_GATE_SETTINGS,
});

export type DocumentRefusalCode =
  | "untrusted-sender"
  | "invalid-payload"
  | "internal-error"
  | "cancelled"
  | "unsupported-format"
  | "unsupported-molecule"
  | "file-too-large"
  | "file-unreadable"
  | "invalid-file"
  | "multiple-records"
  | "invalid-document"
  | "unknown-document"
  | "document-id-mismatch"
  | "stale-revision"
  | "save-failed"
  | "export-failed"
  | "format-mismatch"
  | "batch-failed"
  | "unknown-batch"
  | "unknown-collection"
  | "unknown-recent"
  | "library-failed"
  | "invalid-library"
  | "invalid-settings"
  | "settings-failed"
  | "duplicate-primer-name"
  | "invalid-primer-sequence"
  | "unknown-primer"
  | "library-full"
  | "autosave-failed"
  | "unknown-recovery"
  | "recovery-not-promotable"
  | "recovery-failed"
  | "licence-unreadable";

export interface DocumentRefusal {
  readonly ok: false;
  readonly code: DocumentRefusalCode;
  readonly message: string;
  readonly diagnostics: readonly Diagnostic[];
}

export interface DocumentOpenSuccess extends DocumentDescriptor {
  readonly ok: true;
}

export type DocumentOpenResponse = DocumentOpenSuccess | DocumentRefusal;

/**
 * A gel opened from an `.sdna` project. `documentId` is the opaque session
 * token; `document.documentId` is the canonical identity stored in the file.
 * It never enters the molecule workspace or an OVE surface.
 */
export interface GelDocumentOpenSuccess {
  readonly ok: true;
  readonly kind: "gel";
  readonly documentId: string;
  readonly formatId: DocumentFormatId;
  readonly document: GelDocument;
  readonly savedRevision: number | null;
  readonly diagnostics: readonly Diagnostic[];
}

/** What the renderer's Open command may receive; molecules keep their shape. */
export type DocumentOpenAnyResponse = DocumentOpenResponse | GelDocumentOpenSuccess;

/**
 * One record in a file that holds several molecules. The summary carries only
 * what a chooser needs; the records themselves stay in the main process until
 * the user opens one, and no path is ever included.
 */
export interface RecordSummary {
  /** 0-based position of the record in the file. */
  readonly index: number;
  readonly name: string;
  readonly molecule: MoleculeType;
  readonly topology: "linear" | "circular";
  readonly strandedness: MoleculeDocument["strandedness"];
  readonly length: number;
  readonly featureCount: number;
}

/** A record the reader refused, reported by index instead of being skipped. */
export interface RecordFailureSummary {
  readonly index: number;
  readonly code: string;
  readonly message: string;
}

/**
 * A multi-record file, inspected but not opened. `inspectionId` is the opaque
 * token the follow-up open names; the main process re-checks the same bounded,
 * parsed set, so nothing is reparsed and no path crosses the bridge.
 */
export interface RecordInspectionSuccess {
  readonly ok: true;
  readonly kind: "records";
  readonly inspectionId: string;
  readonly formatId: DocumentFormatId;
  /** Base name only; the absolute path never leaves the main process. */
  readonly fileName: string;
  readonly records: readonly RecordSummary[];
  readonly failures: readonly RecordFailureSummary[];
  readonly diagnostics: readonly Diagnostic[];
}

export type InspectRecordsResponse =
  | DocumentOpenSuccess
  | GelDocumentOpenSuccess
  | RecordInspectionSuccess
  | DocumentRefusal;

export interface OpenRecordsPayload {
  readonly inspectionId: string;
  readonly indices: readonly number[];
}

/**
 * The selected records, each already registered as its own session. A record
 * that could not be opened is reported by index and never silently dropped; the
 * renderer opens one tab per returned record and selects the first.
 */
export interface OpenRecordsSuccess {
  readonly ok: true;
  readonly records: readonly DocumentOpenSuccess[];
  readonly failures: readonly RecordFailureSummary[];
}

export type OpenRecordsResponse = OpenRecordsSuccess | DocumentRefusal;

export interface ImportFeaturesPayload {
  readonly documentId: string;
}

/** One target's features, ready to become one `compound` add-feature command. */
export interface ImportedFeatureGroup {
  /** The sequence id exactly as the track file wrote it. */
  readonly sequenceId: string;
  readonly features: readonly Feature[];
}

export interface ImportFeaturesSuccess {
  readonly ok: true;
  /** Base name of the chosen track file; its path never crosses the bridge. */
  readonly fileName: string;
  readonly formatId: "gff3" | "bed";
  readonly groups: readonly ImportedFeatureGroup[];
  /** Groups whose sequence id resolved to another open document. */
  readonly ignored: readonly { readonly sequenceId: string; readonly count: number }[];
  readonly diagnostics: readonly Diagnostic[];
}

export type ImportFeaturesResponse = ImportFeaturesSuccess | DocumentRefusal;

export interface CreateGelDocumentPayload {
  readonly name: string;
  readonly lanes: readonly GelLane[];
  readonly markerLadderId: string;
  readonly agarosePercent: number;
  readonly buffer: GelBuffer;
}

export interface GelDocumentCreateSuccess {
  readonly ok: true;
  readonly documentId: string;
  readonly formatId: DocumentFormatId;
  readonly document: GelDocument;
  readonly savedRevision: null;
  readonly diagnostics: readonly Diagnostic[];
}

export type GelDocumentCreateResponse = GelDocumentCreateSuccess | DocumentRefusal;

export interface SaveGelDocumentPayload {
  readonly documentId: string;
  readonly document: GelDocument;
}

export interface GelDocumentSaveSuccess {
  readonly ok: true;
  readonly documentId: string;
  readonly formatId: DocumentFormatId;
  readonly revision: number;
  readonly savedRevision: number;
  readonly savedAt: string;
  readonly diagnostics: readonly Diagnostic[];
}

export type GelDocumentSaveResponse = GelDocumentSaveSuccess | DocumentRefusal;

export interface GelFragmentExportPayload {
  /** Base name only; the save handler refuses a path-shaped value. */
  readonly suggestedFileName: string;
  /** The complete fragment-list TSV, newline-terminated, built by the renderer. */
  readonly text: string;
}

/** Longest base file name the gel fragment export save channel accepts. */
export const GEL_FRAGMENT_EXPORT_FILE_NAME_CHARACTER_LIMIT = 255;

/** Upper bound for one fragment list; twelve lanes of bands fit comfortably. */
export const GEL_FRAGMENT_EXPORT_TEXT_CHARACTER_LIMIT = 1024 * 1024;

/** Refuse an export, or an overwrite, above this many UTF-8 bytes. */
export const GEL_FRAGMENT_EXPORT_BYTE_LIMIT = 1024 * 1024;

export interface GelFragmentExportSuccess {
  readonly ok: true;
  /** Base name only; the main process never returns an absolute path. */
  readonly fileName: string;
  readonly bytes: number;
}

export type GelFragmentExportResponse = GelFragmentExportSuccess | DocumentRefusal;

/**
 * A created document has the same shape as an opened one: the format is the
 * default for the molecule (Save As may still change it), `history` is null,
 * `savedRevision` is null because nothing is on disk yet, and the document is
 * already at revision 0, so the renderer marks it dirty.
 */
export interface DocumentCreateSuccess extends DocumentDescriptor {
  readonly ok: true;
}

export type DocumentCreateResponse = DocumentCreateSuccess | DocumentRefusal;

export interface DocumentSaveSuccess {
  readonly ok: true;
  readonly documentId: string;
  readonly formatId: DocumentFormatId;
  readonly revision: number;
  readonly savedRevision: number;
  readonly savedHistoryFingerprint: string | null;
  readonly savedAt: string;
  readonly diagnostics: readonly Diagnostic[];
  /**
   * Canonical document and History Main actually persisted when lifecycle
   * reconciliation changed the request, for example after stripping raw native
   * History metadata from a trimmed project. Absent on ordinary saves so large
   * payloads are not resent.
   */
  readonly reconciled?: {
    readonly document: MoleculeDocument;
    readonly history: HistoryGraph | null;
  };
}

export type DocumentSaveResponse = DocumentSaveSuccess | DocumentRefusal;

export interface DocumentExportSuccess {
  readonly ok: true;
  readonly formatId: DocumentFormatId;
  readonly revision: number;
  readonly savedAt: string;
  /** The target codec's declared preservation contract. */
  readonly capabilities: RepositoryCapabilities;
  readonly diagnostics: readonly Diagnostic[];
}

export type DocumentExportResponse = DocumentExportSuccess | DocumentRefusal;

export interface FeatureExportWritePayload {
  /** Base name only; the save handler refuses a path-shaped value. */
  readonly suggestedFileName: string;
  /** The exact tabular text produced by the renderer model. */
  readonly text: string;
}

/** Longest base file name the feature export save channel accepts. */
export const FEATURE_EXPORT_FILE_NAME_CHARACTER_LIMIT = 255;

/** Upper bound for one tabular export; 10,000 features fit comfortably. */
export const FEATURE_EXPORT_TEXT_CHARACTER_LIMIT = 64 * 1024 * 1024;

export interface FeatureExportWriteSuccess {
  readonly ok: true;
  readonly fileName: string;
}

export type FeatureExportWriteResponse = FeatureExportWriteSuccess | DocumentRefusal;

export interface PrimerExportWritePayload {
  /** Base name only; the save handler refuses a path-shaped value. */
  readonly suggestedFileName: string;
  /** The exact tab-delimited text produced by the renderer model. */
  readonly text: string;
}

/** Longest base file name the primer export save channel accepts. */
export const PRIMER_EXPORT_FILE_NAME_CHARACTER_LIMIT = FEATURE_EXPORT_FILE_NAME_CHARACTER_LIMIT;

/** Upper bound for one primer order; the same bound as the feature export. */
export const PRIMER_EXPORT_TEXT_CHARACTER_LIMIT = FEATURE_EXPORT_TEXT_CHARACTER_LIMIT;

interface PrimerExportWriteSuccess {
  readonly ok: true;
  readonly fileName: string;
}

export type PrimerExportWriteResponse = PrimerExportWriteSuccess | DocumentRefusal;

export interface CrisprTsvExportPayload {
  /** The dialog's suggested name; the save dialog shows it. */
  readonly suggestedFileName: string;
  /** Complete TSV text, newline-terminated and built by the renderer. */
  readonly text: string;
}

/** Longest base file name the guide-table export save channel accepts. */
export const CRISPR_EXPORT_FILE_NAME_CHARACTER_LIMIT = 255;

/** Upper bound for one guide-table export; a maximal 50,000-base scope fits. */
export const CRISPR_EXPORT_TEXT_CHARACTER_LIMIT = 64 * 1024 * 1024;

/** Refuse an export, or an overwrite, above this many UTF-8 bytes. */
export const CRISPR_EXPORT_BYTE_LIMIT = 64 * 1024 * 1024;

export interface CrisprTsvExportSuccess {
  readonly ok: true;
  /** Base name only; the main process never returns an absolute path. */
  readonly fileName: string;
  readonly bytes: number;
}

export type CrisprTsvExportResponse = CrisprTsvExportSuccess | DocumentRefusal;

export interface DocumentAutosaveSuccess {
  readonly ok: true;
  readonly documentId: string;
  readonly journaled: boolean;
  readonly revision: number;
  readonly baseRevision: number;
  readonly reason: "journal-written" | "no-changes";
}

export type DocumentAutosaveResponse = DocumentAutosaveSuccess | DocumentRefusal;

export interface RecoveryListSuccess {
  readonly ok: true;
  readonly entries: readonly RecoveryEntry[];
}

export type RecoveryListResponse = RecoveryListSuccess | DocumentRefusal;

export interface OperationSuccess {
  readonly ok: true;
}

export type OperationResponse = OperationSuccess | DocumentRefusal;

export interface SlapGeneBridge {
  /**
   * The theme main resolved before the window loaded. A plain value, not a
   * request: reading it is synchronous so the first paint is already themed.
   */
  readonly initialTheme: ResolvedTheme;
  /** Subscribe to preference and OS appearance changes; returns an unsubscribe. */
  onThemeChanged(listener: (snapshot: ThemeSnapshot) => void): () => void;
  /**
   * Subscribe to Main's whole-window close requests; returns an unsubscribe.
   * Main keeps the window open until the renderer confirms through
   * `confirmWindowClose`.
   */
  onWindowCloseRequested(listener: (request: WindowCloseRequest) => void): () => void;
  /**
   * Answer Main's pending whole-window close request. Only a matching trusted
   * `allow` closes the window; `cancel` leaves the application open.
   */
  confirmWindowClose(
    payload: WindowCloseConfirmationPayload,
  ): Promise<WindowCloseConfirmationResponse>;
  /**
   * Report the theme that is actually applied to the document, so main can hold
   * the window back until the first visible frame carries the right theme.
   */
  reportThemeApplied(theme: ResolvedTheme): Promise<ThemeAppliedResponse>;
  getShellInfo(): Promise<ShellInfo>;
  copyText(payload: ClipboardWritePayload): Promise<ClipboardWriteResponse>;
  readClipboardText(): Promise<ClipboardReadResponse>;
  exportHistoryText(payload: HistoryExportPayload): Promise<HistoryExportResponse>;
  printHistory(payload: HistoryPrintPayload): Promise<HistoryPrintResponse>;
  createDocument(payload: CreateDocumentPayload): Promise<DocumentCreateResponse>;
  openDocument(): Promise<DocumentOpenAnyResponse>;
  /**
   * Open a single OS-dropped file through the main-process document authority.
   * The preload resolves the `File` to a path in trusted code; the renderer
   * receives only the normal document-open response, never the path.
   */
  openDroppedFile(file: DroppedFile): Promise<DocumentOpenAnyResponse>;
  /**
   * Subscribe to queued OS-open notifications; returns an unsubscribe. Main
   * sends only an opaque request id, never the filesystem path.
   */
  onOsOpenRequested(listener: (request: OsOpenRequest) => void): () => void;
  /** Acknowledge that the renderer is subscribed and can drain queued opens. */
  reportOsOpenReady(): Promise<OperationResponse>;
  /**
   * Ask Main to open one queued OS request through the document service. The
   * renderer receives the ordinary document-open response, never the path.
   */
  openOsFile(payload: OsOpenRequestPayload): Promise<DocumentOpenAnyResponse>;
  inspectRecords(): Promise<InspectRecordsResponse>;
  openRecords(payload: OpenRecordsPayload): Promise<OpenRecordsResponse>;
  registerRecoveredAncestor(
    payload: RegisterRecoveredAncestorPayload,
  ): Promise<DocumentOpenResponse>;
  importFeatures(payload: ImportFeaturesPayload): Promise<ImportFeaturesResponse>;
  createGelDocument(payload: CreateGelDocumentPayload): Promise<GelDocumentCreateResponse>;
  saveGelDocument(payload: SaveGelDocumentPayload): Promise<GelDocumentSaveResponse>;
  saveGelDocumentAs(payload: SaveGelDocumentPayload): Promise<GelDocumentSaveResponse>;
  exportGelFragments(payload: GelFragmentExportPayload): Promise<GelFragmentExportResponse>;
  saveDocument(payload: DocumentSavePayload): Promise<DocumentSaveResponse>;
  saveDocumentAs(payload: DocumentSavePayload): Promise<DocumentSaveResponse>;
  exportDocument(payload: DocumentExportPayload): Promise<DocumentExportResponse>;
  writeFeatureExport(payload: FeatureExportWritePayload): Promise<FeatureExportWriteResponse>;
  writePrimerExport(payload: PrimerExportWritePayload): Promise<PrimerExportWriteResponse>;
  exportCrisprTsv(payload: CrisprTsvExportPayload): Promise<CrisprTsvExportResponse>;
  autosaveDocument(payload: DocumentSavePayload): Promise<DocumentAutosaveResponse>;
  listRecoveryEntries(): Promise<RecoveryListResponse>;
  restoreRecoveryEntry(payload: RecoveryIdPayload): Promise<DocumentOpenResponse>;
  discardRecoveryEntry(payload: RecoveryIdPayload): Promise<OperationResponse>;
  closeDocument(payload: DocumentIdPayload): Promise<OperationResponse>;
  setDocumentHybridization(payload: DocumentHybridizationPayload): Promise<OperationResponse>;
  planBatchConversion(payload: BatchPlanPayload): Promise<BatchPlanResponse>;
  runBatchConversion(payload: BatchConvertPayload): Promise<BatchRunResponse>;
  planBatchHistoryTrim(payload: HistoryTrimPlanPayload): Promise<HistoryTrimPlanResponse>;
  saveSelectedBatchHistoryTrim(
    payload: SaveSelectedHistoryTrimPayload,
  ): Promise<SaveSelectedHistoryTrimResponse>;
  listCollection(): Promise<CollectionListResponse>;
  addCurrentToCollection(payload: DocumentIdPayload): Promise<OperationResponse>;
  removeFromCollection(payload: CollectionIdPayload): Promise<OperationResponse>;
  openCollectionEntry(payload: CollectionIdPayload): Promise<DocumentOpenResponse>;
  listRecentFiles(): Promise<RecentListResponse>;
  openRecentFile(payload: RecentIdPayload): Promise<DocumentOpenResponse>;
  listPrimerLibrary(): Promise<PrimerLibraryListResponse>;
  addLibraryPrimer(payload: PrimerLibraryInput): Promise<PrimerLibraryMutationResponse>;
  updateLibraryPrimer(payload: PrimerLibraryUpdatePayload): Promise<PrimerLibraryMutationResponse>;
  removeLibraryPrimer(payload: PrimerLibraryIdPayload): Promise<PrimerLibraryMutationResponse>;
  importPrimersFromDocument(
    payload: PrimerLibraryImportPayload,
  ): Promise<PrimerLibraryImportResponse>;
  importPrimerLibraryCsv(): Promise<PrimerLibraryImportResponse>;
  exportPrimerLibraryCsv(): Promise<PrimerLibraryExportResponse>;
  importTrace(): Promise<TraceImportResponse>;
  exportEnzymeSets(payload: EnzymeSetExportPayload): Promise<EnzymeSetExportResponse>;
  importEnzymeSets(): Promise<EnzymeSetImportResponse>;
  readLicenceInventory(): Promise<LicenceInventoryResponse>;
  /** Open one approved About link in the system browser; main validates the URL. */
  openExternal(url: string): Promise<OperationResponse>;
  readSettings(): Promise<SettingsResponse>;
  updateSettings(payload: SettingsValues): Promise<SettingsResponse>;
  /** The host platform, available synchronously for the first render. */
  readonly platform: string;
  /** Mirror the renderer's command menus into the macOS application menu. */
  updateNativeMenu(menus: readonly NativeMenuDefinition[]): Promise<OperationResponse>;
  /** Subscribe to native menu commands selected in the macOS menu bar. */
  onNativeMenuAction(listener: (action: string) => void): () => void;
}

export function documentRefusal(
  code: DocumentRefusalCode,
  message: string,
  diagnostics: readonly Diagnostic[] = [],
): DocumentRefusal {
  return { ok: false, code, message, diagnostics };
}
