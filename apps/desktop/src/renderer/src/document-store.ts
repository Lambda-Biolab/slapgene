/**
 * Renderer document store over the R3c-1 preload bridge.
 *
 * It owns exactly one core `DocumentAuthority` and one adapter
 * `DocumentWorkspace` at a time. The authority is seeded from the canonical
 * documents the main-process document service returns; the workspace owns the
 * tabs, sessions, surfaces, revisions and History. The store never holds a
 * second copy of a document, never advances a revision and never mutates a
 * `MoleculeDocument`.
 *
 * The authority manages its documents incrementally: a document opened after
 * the first one is registered on the live authority and opened in place, so its
 * siblings keep their content, revision, History, undo/redo stacks and mounted
 * surfaces. Only the first workspace creation, and reopening an id the adapter
 * already closed, rebuild the authority and remount the surfaces.
 */
import {
  DocumentAuthority,
  type DocumentProperties,
  type HistoryGraph,
  type Feature,
  type MethylationFlags,
  type MoleculeDocument,
  type MutationOperation,
  type Primer,
  type SelectionState,
  type Span,
  type Topology,
  type ValidationResult,
} from "@slapgene/core";
import {
  DocumentWorkspace,
  SurfaceDisposedError,
  WorkspaceError,
  alignmentRunFromTrace,
  type AdapterSelection,
  type OveSurfaceHandle,
} from "@slapgene/ove-adapter";
import type {
  BatchConvertPayload,
  BatchPlanPayload,
  BatchPlanResponse,
  BatchRunResponse,
  CollectionIdPayload,
  CreateDocumentPayload,
  CreateGelDocumentPayload,
  CrisprTsvExportResponse,
  DocumentCreateResponse,
  DocumentExportPayload,
  DocumentExportResponse,
  DocumentAutosaveResponse,
  DocumentFormatId,
  DocumentOpenAnyResponse,
  DocumentOpenResponse,
  DocumentSaveResponse,
  DroppedFile,
  HybridizationPolicy,
  HistoryTrimPlanPayload,
  HistoryTrimPlanResponse,
  FeatureExportWriteResponse,
  HistoryPrintPayload,
  HistoryPrintResponse,
  ImportFeaturesResponse,
  ImportedFeatureGroup,
  OpenRecordsPayload,
  RecordFailureSummary,
  RecoveryEntry,
  RecoveryListResponse,
  GelDocumentCreateResponse,
  GelDocumentOpenSuccess,
  GelDocumentSaveResponse,
  GelFragmentExportResponse,
  SlapGeneBridge,
  OperationResponse,
  PrimerExportWriteResponse,
  PrimerLibraryEntry,
  PrimerLibraryExportResponse,
  PrimerLibraryIdPayload,
  PrimerLibraryImportResponse,
  PrimerLibraryInput,
  PrimerLibraryListResponse,
  PrimerLibraryMutationResponse,
  PrimerLibraryUpdatePayload,
  RecentIdPayload,
  SaveGelDocumentPayload,
  SaveSelectedHistoryTrimPayload,
  SaveSelectedHistoryTrimResponse,
  TraceImportResponse,
} from "../../shared/ipc";
import { documentRefusal } from "../../shared/ipc";
import { historyFingerprint } from "../../shared/history-fingerprint";
import { copyHistoryText } from "./history-clipboard";
import {
  emptyHistoryDisplayState,
  hiddenEventIdsFor,
  type HistoryDisplayScope,
  type HistoryDisplayState,
} from "./history-display-state";
import { historyExportText } from "./history-text-model";
import { describeSaveRefusal } from "./save-refusal";
import {
  inspectHistoryPrimer as inspectHistoryPrimerProjection,
  recoverHistoryAncestor as recoverHistoryAncestorProjection,
  type HistoryAncestorRecoveryResult,
  type HistoryAncestorRecoverySuccess,
  type HistoryPrimerInspectionResult,
  type HistoryRecoveryFailure,
} from "./history-inspection";
import type { HistoryAncestorOpenRequest, HistoryPrimerOpenRequest } from "./history-graph-model";
import type { DocumentPanel } from "./layout";
import { SurfaceRegistry } from "./surface-registry";
import { SelectionFanout } from "./selection-fanout";
import { WorkspaceLifecycle } from "./workspace-lifecycle";
import { EnzymeSetService, type EnzymeSetServicePorts } from "./enzyme-set-service";
import { LibraryService, type LibraryServicePorts } from "./library-service";
import { PrimerLibraryService, type PrimerLibraryPorts } from "./primer-library-service";
import { SettingsService, type SettingsServicePorts } from "./settings-service";
import {
  annotationIdOf,
  documentIsClean,
  documentSummary,
  historyLoadedWithLimitationsMessage,
  historyNotImportedMessage,
  readReconciledSave,
  reconciledAuthorityCheckpoint,
  reverseComplementFailure,
  reverseComplementSuccess,
  sameSnapshot,
  saveRequest,
  type DocumentRuntime,
  type DocumentSeed,
  type DocumentShellSnapshot,
  type DocumentSummary,
  type ReconciledSaveRead,
  type ReverseComplementWriteResult,
} from "./document-snapshot";
import {
  adapterSelectionFrom,
  hasSelectionValue,
  rangeSpansOf,
  sameSelectionValue,
  selectionKind,
  selectionValue,
  type DocumentSelectionValue,
  type SelectionSummary,
} from "./selection-value";
import { buildSelectionExportDocument } from "./export-selection-model";
import type { GelFragmentExportPlan } from "./gel-export-model";
import {
  buildPrimerPairOperation,
  planPrimerPairNames,
  primerDesignScienceEngine,
  type PrimerPair,
} from "./primer-design-model";
import {
  buildAddPrimerOperation,
  buildAddedPrimer,
  buildRemovePrimerOperation,
  buildUpdatePrimerOperation,
  buildUpdatedPrimer,
  deriveLibraryPrimerSite,
  normalisePrimerColor,
  siteMatchesSequence,
  type PrimerBindingCandidate,
  type PrimerEditDraft,
} from "./primer-edit-model";
import {
  buildAddFeatureOperation,
  buildAddedFeature,
  buildDuplicatedFeature,
  buildRemoveFeatureOperation,
  buildUpdateFeatureOperation,
  buildUpdatedFeature,
  locationsEqual,
  normaliseFeatureColor,
  type FeatureEditDraft,
} from "./feature-edit-model";
import {
  planAddTranslation,
  planRemoveTranslation,
  planUpdateTranslation,
  type TranslationDraft,
  type TranslationWriteResult,
} from "./translation-edit-model";
import { buildFeatureExport, type FeatureExportSelection } from "./feature-export-model";
import { buildPrimerExport } from "./primer-export-model";
import { isTopologyChange, setTopologyOperation, topologyRefusal } from "./topology-model";
import {
  buildSetMethylationOperation,
  methylationFlagsEqual,
  methylationGuard,
  type MethylationGuardFailure,
} from "./methylation-model";
import { planDnaEnds, type DnaEndsDraft, type DnaEndsFailure } from "./dna-ends-model";
import type { TraceAlignment } from "./trace-model";

export type { DocumentPanel } from "./layout";

export type PrimerUseResult =
  | {
      readonly ok: true;
      readonly primerId: string;
      /** The site written to `snapgene.bindingSite`, with the 1-based display span. */
      readonly binding: PrimerBindingCandidate;
    }
  | {
      readonly ok: false;
      /**
       * The named refusal: `no-document`, `already-present`, the derivation's own
       * `primer-edit.no-exact-site` or `primer-edit.multiple-exact-sites`, or the
       * authority's `refused`.
       */
      readonly code: string;
      readonly message: string;
    };

export type PrimerPairAddResult =
  | {
      readonly ok: true;
      readonly names: { readonly forward: string; readonly reverse: string };
      readonly ids: { readonly forward: string; readonly reverse: string };
    }
  | {
      readonly ok: false;
      readonly code: "no-document" | "changed" | "refused";
      readonly message: string;
    };

/** One manual primer command's outcome, named so dialogs can show the refusal. */
export type PrimerWriteResult =
  | { readonly ok: true; readonly primerId: string }
  | {
      readonly ok: false;
      readonly code: "no-document" | "not-dna" | "no-site" | "changed" | "missing" | "refused";
      readonly message: string;
    };

/** One feature command's outcome, named so dialogs can show the refusal. */
export type FeatureWriteResult =
  | { readonly ok: true; readonly featureId: string }
  | {
      readonly ok: false;
      readonly code:
        | "no-document"
        | "missing"
        | "changed"
        | "multi-range-location"
        | "unsupported-location"
        | "refused";
      readonly message: string;
    };

/**
 * One feature-track import's outcome. Each group is one `compound` command, so
 * `groups` is also the number of revisions, History nodes and undo steps the
 * import added; `features` is the total feature count.
 */
export type FeatureImportResult =
  | {
      readonly ok: true;
      readonly fileName: string;
      readonly groups: number;
      readonly features: number;
      readonly ignored: readonly { readonly sequenceId: string; readonly count: number }[];
      readonly warnings: number;
    }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
    };

/**
 * One topology command's outcome. `changed: false` is the same-value apply: it
 * reports success without submitting, so it leaves the revision and History
 * untouched. A refusal keeps the authority's own diagnostic code.
 */
export type TopologyWriteResult =
  | { readonly ok: true; readonly changed: boolean }
  | {
      readonly ok: false;
      readonly code: "no-document" | "not-dna" | "refused";
      readonly refusal: string | null;
      readonly message: string;
    };

/**
 * One methylation edit's outcome. `changed` is false when the requested flags
 * already match the document, in which case no command was submitted and no
 * History node exists.
 */
export type MethylationWriteResult =
  | { readonly ok: true; readonly changed: boolean }
  | MethylationGuardFailure
  | { readonly ok: false; readonly code: "refused"; readonly message: string };

/**
 * One document-properties outcome. A refusal keeps the authority's own first
 * error text so the form can show why the edit was rejected.
 */
export type SetDocumentPropertiesResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: string; readonly message: string };

/**
 * One Edit DNA Ends outcome. `changed` is false when the draft trims nothing
 * and adds nothing, in which case no command was submitted and no History node
 * exists.
 */
export type DnaEndsWriteResult =
  | { readonly ok: true; readonly changed: boolean }
  | DnaEndsFailure
  | { readonly ok: false; readonly code: "refused"; readonly message: string };

/**
 * One project-only History-management outcome. Molecular content, revision,
 * undo/redo and session display state are never changed by these actions; a
 * success carries the canonical graph, which is null after erase-to-null.
 */
type HistoryManagementResult =
  | { readonly ok: true; readonly history: HistoryGraph | null }
  | {
      readonly ok: false;
      readonly code: "no-document" | "not-project" | "invalid-input" | "refused";
      readonly refusal: string | null;
      readonly message: string;
    };

type HistoryManagementFailure = Extract<HistoryManagementResult, { readonly ok: false }>;

/** A dirty document waiting for the user's close choice in the shell. */
export interface PendingCloseDocument {
  readonly documentId: string;
  readonly documentName: string;
  readonly busy: boolean;
  readonly error: string | null;
  /** True only when the document has a saved target a recovery journal can bind to. */
  readonly canCloseWithRecovery: boolean;
}

/** One bulk window-close decision's result; failures carry a path-free reason. */
export type WindowCloseBulkOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/** One recovery entry action's outcome for the startup recovery modal. */
export type RecoveryActionResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/** Debounce before a dirty saved document's recovery journal is rewritten. */
const AUTOSAVE_DEBOUNCE_MS = 400;

const EMPTY_SELECTION: SelectionSummary = Object.freeze({ spans: [], caret: null });

const INITIAL_SNAPSHOT: DocumentShellSnapshot = Object.freeze({
  status: "idle",
  message: null,
  busy: false,
  documents: [],
  activeDocumentId: null,
  activePanel: "map",
  selection: EMPTY_SELECTION,
  generation: 0,
  inspection: null,
  saveRefusal: null,
});

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function freshStableId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

function historyRecoveryFailure(
  code: string,
  message: string,
  diagnostics: HistoryRecoveryFailure["diagnostics"] = [],
): HistoryRecoveryFailure {
  return { ok: false, code, message, diagnostics };
}

function recoveredAncestorPayload(result: HistoryAncestorRecoverySuccess): {
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph;
} {
  return { document: result.document, history: result.history };
}

interface RecoverySource {
  readonly ok: true;
  readonly bridge: SlapGeneBridge;
  readonly workspace: DocumentWorkspace;
  readonly history: HistoryGraph;
}

function recoverySourceFor(args: {
  readonly bridge: SlapGeneBridge | null;
  readonly workspace: DocumentWorkspace | null;
  readonly sourceDocumentId: string;
  readonly busy: boolean;
}): RecoverySource | HistoryRecoveryFailure {
  if (args.bridge === null) {
    return historyRecoveryFailure(
      "history.recovery.unavailable",
      "The desktop bridge is unavailable",
    );
  }
  if (args.workspace === null || !args.workspace.isOpen(args.sourceDocumentId)) {
    return historyRecoveryFailure(
      "history.recovery.unavailable",
      "The source document is not open",
    );
  }
  if (args.busy) {
    return historyRecoveryFailure(
      "history.recovery.busy",
      "Another document operation is in progress",
    );
  }
  const history = args.workspace.history(args.sourceDocumentId);
  if (history === null) {
    return historyRecoveryFailure(
      "history.recovery.invalid-history",
      "The source document has no History graph to recover from",
    );
  }
  return { ok: true, bridge: args.bridge, workspace: args.workspace, history };
}

function historyManagementFailure(
  code: HistoryManagementFailure["code"],
  refusal: string | null,
  message: string,
): HistoryManagementFailure {
  return { ok: false, code, refusal, message };
}

/** The import's one status line: applied counts, then any ignored records. */
function importSummary(
  features: number,
  fileName: string,
  groups: number,
  ignored: readonly { readonly count: number }[],
): string {
  const skipped = ignored.reduce((sum, group) => sum + group.count, 0);
  return (
    `Imported ${String(features)} feature(s) from ${fileName} as ${String(groups)} revision(s)` +
    (skipped === 0
      ? ""
      : `; ${String(skipped)} feature(s) named another open document and were not applied`)
  );
}

/**
 * Status text after a record open: the count of opened tabs, plus the records
 * that did not open. The failure line names the record positions the file
 * reader refused, so a partial open is never silent.
 */
function openRecordsMessage(
  openedCount: number,
  failures: readonly RecordFailureSummary[],
): string | null {
  if (failures.length === 0) return null;
  const positions = failures.map((entry) => String(entry.index + 1)).join(", ");
  const opened = openedCount === 0 ? "No record opened" : `${String(openedCount)} record(s) opened`;
  return `${opened}; record(s) ${positions} could not be opened: ${failures[0]?.message ?? ""}`;
}

/** One open document's authoritative snapshot inputs for close and autosave. */
interface OpenDocumentContext {
  readonly workspace: DocumentWorkspace;
  readonly runtime: DocumentRuntime;
  readonly document: MoleculeDocument;
  readonly history: HistoryGraph | null;
  readonly fingerprint: string | null;
  readonly dirty: boolean;
}

/** The authority entry fields an adopted save replaces; selections are kept. */
interface MutableAuthorityEntry {
  document: MoleculeDocument;
  history: HistoryGraph | null;
  undo: readonly { readonly document: MoleculeDocument }[];
  redo: readonly { readonly document: MoleculeDocument }[];
  managementUndo: readonly { readonly history: HistoryGraph | null; readonly revision: number }[];
  managementRedo: readonly { readonly history: HistoryGraph | null; readonly revision: number }[];
}

interface MutableAuthorityInternals {
  readonly documents: Map<string, MutableAuthorityEntry>;
}

export class DocumentStore {
  /**
   * The mounted surfaces and the addressed one. The registry is synchronous and
   * calls back into this store for the workspace reads and the refresh, which is
   * what keeps those two in one place.
   */
  private readonly surfaceRegistry = new SurfaceRegistry({
    restoreSurfaceSelection: (handle, surfaceId) => {
      this.selectionFanout.restoreSelection(handle, surfaceId);
    },
    refresh: (force) => {
      this.refresh(force);
    },
    activeDocumentId: () => this.activeDocumentId(),
    activePanel: () => this.snapshot.activePanel,
  });
  /**
   * The document-wide selection and its fan-out to every mounted surface of the
   * document. It holds the recorded values and the write loop; the workspace
   * read, the mounted handles and the addressed pane are borrowed here.
   */
  private readonly selectionFanout = new SelectionFanout({
    workspace: () => this.workspace,
    addressedSurface: () => this.surfaceRegistry.addressedSurface,
    hasSurface: (surfaceId) => this.surfaceRegistry.hasSurface(surfaceId),
    applyViewSelection: (target, selection) =>
      this.surfaceRegistry.applyViewSelection(target, selection),
  });
  /**
   * The authority/workspace pair, the tab order, the per-document runtimes and
   * the pending inspection. The lifecycle publishes through this store so the
   * snapshot stays the one value the shell renders.
   */
  private readonly lifecycle = new WorkspaceLifecycle({
    snapshot: () => this.snapshot,
    publish: (next) => {
      this.publish(next);
    },
    refresh: (force) => {
      this.refresh(force);
    },
    resetObservations: () => {
      this.selectionFanout.resetObservations();
    },
    workspaceRebuilt: () => {
      this.observeCommits();
    },
  });
  /**
   * The primer-library feature over the same bridge, publish channel,
   * addressed document and runtimes the rest of the store uses. The service
   * owns the library's null-bridge, refusal and error policy; the store owns
   * the shell reads and status lines the service borrows through these ports.
   */
  private readonly primerLibraryPorts: PrimerLibraryPorts = {
    bridge: () => this.bridge(),
    reportError: (error) => {
      this.publish({ ...this.snapshot, message: errorMessage(error) });
    },
    reportRefusal: (message) => {
      this.publish({ ...this.snapshot, message });
    },
    addressedPrimers: () => {
      const target = this.addressed();
      const workspace = this.workspace;
      if (target === null || workspace === null) return null;
      const runtime = this.runtimes.get(target.documentId);
      if (runtime === undefined) return null;
      return {
        documentId: runtime.token,
        primers: workspace.document(target.documentId).primers,
      };
    },
  };
  private readonly primerLibrary = new PrimerLibraryService(this.primerLibraryPorts);
  /**
   * The settings feature over the same bridge and publish channel the rest of
   * the store uses. The service owns the settings' null-bridge, refusal and
   * thrown-error policy; the store owns the shell reads and status lines the
   * service borrows through these ports. The public field below is the seam:
   * no settings method remains on the store itself.
   */
  private readonly settingsServicePorts: SettingsServicePorts = {
    bridge: () => this.bridge(),
    reportError: (error) => {
      this.publish({ ...this.snapshot, message: errorMessage(error) });
    },
    reportRefusal: (message) => {
      this.publish({ ...this.snapshot, message });
    },
  };
  readonly settingsService = new SettingsService(this.settingsServicePorts);
  /**
   * The enzyme-set file feature over the same bridge and publish channel the
   * rest of the store uses. The service owns the enzyme-set file channel's
   * null-bridge and thrown-error policy; the store owns the shell reads and
   * status lines the service borrows through these ports. The public field
   * below is the seam: no enzyme-set file method remains on the store itself.
   */
  private readonly enzymeSetServicePorts: EnzymeSetServicePorts = {
    bridge: () => this.bridge(),
    reportError: (error) => {
      this.publish({ ...this.snapshot, message: errorMessage(error) });
    },
  };
  readonly enzymeSetService = new EnzymeSetService(this.enzymeSetServicePorts);
  /**
   * The library list/mutation feature over the same bridge, publish channel
   * and addressed document the rest of the store uses. The service owns the
   * lists' and collection mutations' null-bridge, refusal and thrown-error
   * policy; the store owns the shell reads and status lines the service
   * borrows through these ports. Opening a library entry is not here: it
   * stays the store's document-open path because it changes the workspace,
   * the busy state and the status line together.
   */
  private readonly libraryServicePorts: LibraryServicePorts = {
    bridge: () => this.bridge(),
    addressedToken: () => {
      const target = this.addressed();
      if (target === null) return null;
      const runtime = this.runtimes.get(target.documentId);
      return runtime === undefined ? null : runtime.token;
    },
    reportError: (error) => {
      this.publish({ ...this.snapshot, message: errorMessage(error) });
    },
    reportRefusal: (message) => {
      this.publish({ ...this.snapshot, message });
    },
  };
  readonly libraryService = new LibraryService(this.libraryServicePorts);
  private snapshot: DocumentShellSnapshot = INITIAL_SNAPSHOT;
  /**
   * Session-only History hiding keyed by `{documentId, paneId}` scope.
   * It never edits the graph or any document state, and the shell's menu and
   * toolbar resolve hidden events only for the scope they act on.
   */
  private historyDisplay: HistoryDisplayState = emptyHistoryDisplayState();
  private readonly listeners = new Set<() => void>();
  /**
   * Gel analysis documents have no authority/workspace presence: the shell owns
   * their tabs. Open hands a gel descriptor to this sink and never to
   * `DocumentWorkspace` or an OVE surface.
   */
  private gelDocumentSink: ((descriptor: GelDocumentOpenSuccess) => void) | null = null;
  /** The workspace whose sessions are feeding the commit observer, if any. */
  private observedWorkspace: DocumentWorkspace | null = null;
  /** Releases the single commit subscription; null while no listener is bound. */
  private releaseCommitObserver: (() => void) | null = null;
  private releaseViewObserver: (() => void) | null = null;
  /** True while `refresh` is reading and writing; see the guard there. */
  private refreshing = false;
  /** The dirty document awaiting Save, Don't Save, Close with Recovery, or Cancel. */
  private closeRequest: PendingCloseDocument | null = null;
  /** The open document ids a safe Close All is resolving; null when idle. */
  private closeAllSequence: string[] | null = null;
  /** Ids in the Close All sequence whose prompt decision is resolved. */
  private closeAllResolved = new Set<string>();
  /** Resolves the promise returned by Close All once prompts finish or cancel. */
  private closeAllCompletion: ((completed: boolean) => void) | null = null;
  /** Per-document debounce timers for automatic recovery journals. */
  private readonly autosaveTimers = new Map<string, number>();
  private readonly autosaveScheduled = new Map<string, string>();
  private readonly autosaveHandled = new Map<string, string>();
  private readonly autosaveInFlight = new Map<string, string>();

  private get workspace(): DocumentWorkspace | null {
    return this.lifecycle.workspace;
  }

  private get runtimes(): ReadonlyMap<string, DocumentRuntime> {
    return this.lifecycle.runtimes;
  }

  /**
   * Hold one commit subscription while at least one shell listener is
   * subscribed, and none before. React's `useSyncExternalStore` is the only
   * caller, so the constructor stays zero-argument and idle, and a store built
   * against a `window` stub with no timers is never started by construction.
   *
   * A commit that changes the selection or the dirty/undo state now reaches the
   * snapshot at the moment it is applied instead of on the next 150 ms tick.
   */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    this.observeCommits();
    return (): void => {
      if (!this.listeners.delete(listener)) return;
      if (this.listeners.size === 0) this.stopObservingCommits();
    };
  };

  getSnapshot = (): DocumentShellSnapshot => this.snapshot;

  /**
   * Point the commit channel at the current workspace's sessions. A rebuilt
   * authority installs a new workspace and therefore new sessions, so the
   * subscription is bound to the pair rather than to the store's lifetime.
   */
  private observeCommits(): void {
    const workspace = this.workspace;
    if (workspace === null || this.listeners.size === 0) {
      this.stopObservingCommits();
      return;
    }
    if (workspace === this.observedWorkspace) return;
    this.stopObservingCommits();
    this.observedWorkspace = workspace;
    this.releaseCommitObserver = workspace.onCommitted(() => {
      // `refresh` is a write-capable read: it syncs the document selection
      // before it computes the snapshot, and the observer must not skip that.
      this.refresh();
    });
    // A view-only change (the selected primer) commits nothing but does change
    // what Copy can act on. Force the publish: no snapshot field changed, so
    // the usual equality check would skip the re-render the menu needs.
    this.releaseViewObserver = workspace.onViewChanged(() => {
      this.refresh(true);
    });
  }

  /** Release the commit subscription; idempotent, and called on the last listener. */
  private stopObservingCommits(): void {
    this.releaseCommitObserver?.();
    this.releaseViewObserver?.();
    this.releaseCommitObserver = null;
    this.releaseViewObserver = null;
    this.observedWorkspace = null;
  }

  currentWorkspace(): DocumentWorkspace | null {
    return this.lifecycle.currentWorkspace();
  }

  activeDocumentId(): string | null {
    return this.lifecycle.activeDocumentId();
  }

  /**
   * Register the mounted OVE surface that renders a document panel. Shell
   * gestures that originate outside OVE (Select All, Insert) must move the
   * visible selection/caret through this handle; updating only the core
   * selection would leave the editor looking unchanged. A remounted surface
   * (pane move, tab switch, authority rebuild) also restores the core selection
   * it already owns.
   */
  registerSurface(surfaceId: string, handle: OveSurfaceHandle, panel: DocumentPanel): () => void {
    return this.surfaceRegistry.register(surfaceId, handle, panel);
  }

  /** Bring a document panel's mounted surface to its current core selection. */
  reveal(documentId: string, panel: DocumentPanel): void {
    this.surfaceRegistry.reveal(documentId, panel);
  }

  /** Point the shell at the focused pane's document surface. */
  setAddressedSurface(documentId: string, surfaceId: string): void {
    this.surfaceRegistry.setAddressed(documentId, surfaceId);
  }

  clearAddressedSurface(): void {
    this.surfaceRegistry.clearAddressed();
  }

  /**
   * Resolve the surface for a document panel, preferring the addressed surface
   * when it renders that panel. A duplicated document's second pane therefore
   * keeps its own selection for shell gestures.
   */
  private resolveSurface(documentId: string, panel: DocumentPanel): string {
    return this.surfaceRegistry.resolve(documentId, panel);
  }

  setGelDocumentSink(sink: ((descriptor: GelDocumentOpenSuccess) => void) | null): void {
    this.gelDocumentSink = sink;
  }

  /**
   * File ▸ Open. One record (or a project/gel) opens exactly as before; a file
   * holding several records becomes an inspection and the record chooser, so
   * the renderer never has to parse the file or guess which record the user
   * meant.
   */
  async openDocument(): Promise<string | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.lifecycle.setInspection(null);
    this.publish({ ...this.snapshot, busy: true, message: null, inspection: null });
    try {
      const response = await bridge.inspectRecords();
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return null;
      }
      if ("kind" in response) {
        if (response.kind === "records") {
          this.lifecycle.setInspection(response);
          this.publish({ ...this.snapshot, busy: false, inspection: response });
          return null;
        }
        this.gelDocumentSink?.(response);
        this.publish({ ...this.snapshot, busy: false, message: null });
        return null;
      }
      const warning = this.acceptOpenedDocument(response);
      if (warning !== null) this.publish({ ...this.snapshot, message: warning });
      this.refresh();
      return response.document.documentId;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
    } finally {
      this.publish({ ...this.snapshot, busy: false });
    }
    this.refresh();
    return null;
  }

  /**
   * Open one OS-dropped file through the main-process document authority. The
   * preload resolved the `File` to a path in trusted code; this store receives
   * only the document-open response and returns the opened molecule id so a
   * caller can select it as a source. A refusal, a multi-record file or a gel
   * result is reported truthfully and selects nothing.
   */
  async openDroppedFile(file: DroppedFile): Promise<string | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.openDroppedFile(file);
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return null;
      }
      if ("kind" in response) {
        // The main path refuses a gel, so this is defensive: a non-DNA result
        // must never be silently adopted as a DNA source.
        this.publish({
          ...this.snapshot,
          busy: false,
          message: "The dropped file is a gel document and cannot be used as a DNA source",
        });
        return null;
      }
      const warning = this.acceptOpenedDocument(response);
      if (warning !== null) this.publish({ ...this.snapshot, message: warning });
      this.refresh();
      return response.document.documentId;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
    } finally {
      this.publish({ ...this.snapshot, busy: false });
    }
    this.refresh();
    return null;
  }

  /**
   * Open one queued OS request through the ordinary document authority. Main
   * owns the path and resolves the opaque request id; the store accepts the
   * response exactly like a picked or dropped file and reports refusals in the
   * status line without writing anything.
   */
  async openOsFile(requestId: string): Promise<DocumentOpenAnyResponse | null> {
    const bridge = this.bridge();
    if (bridge === null) return null;
    await this.waitUntilIdle();
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.openOsFile({ requestId });
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return response;
      }
      if ("kind" in response) {
        this.gelDocumentSink?.(response);
        this.publish({ ...this.snapshot, busy: false, message: null });
        this.refresh();
        return response;
      }
      const warning = this.acceptOpenedDocument(response);
      if (warning !== null) this.publish({ ...this.snapshot, message: warning });
      this.refresh();
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    } finally {
      this.publish({ ...this.snapshot, busy: false });
    }
  }

  /** Wait for an in-flight shell operation so a queued OS open is never lost. */
  private waitUntilIdle(): Promise<void> {
    if (!this.snapshot.busy) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const stop = this.subscribe(() => {
        if (this.snapshot.busy) return;
        stop();
        resolve();
      });
      if (!this.snapshot.busy) {
        stop();
        resolve();
      }
    });
  }

  /** Close the record chooser without opening anything. */
  dismissInspection(): void {
    if (this.lifecycle.currentInspection === null) return;
    this.lifecycle.setInspection(null);
    this.publish({ ...this.snapshot, inspection: null });
  }

  /**
   * Recover one recorded ancestor from the source document's canonical History
   * into a separate, pathless, unsaved tab. The source workspace authority and
   * History are read only; all recovered identities and the new tab come from
   * the validated projection and Main's session registration.
   */
  async recoverHistoryAncestor(
    sourceDocumentId: string,
    request: HistoryAncestorOpenRequest,
  ): Promise<HistoryAncestorRecoveryResult> {
    const source = recoverySourceFor({
      bridge: this.bridge(),
      workspace: this.workspace,
      sourceDocumentId,
      busy: this.snapshot.busy,
    });
    if (!source.ok) {
      this.publish({ ...this.snapshot, message: source.message });
      return source;
    }
    const projected = recoverHistoryAncestorProjection({
      history: source.history,
      request,
      documentId: freshStableId("doc_recovered"),
      nextId: (prefix) => freshStableId(prefix),
      existingNames: this.snapshot.documents.map((entry) => entry.name),
    });
    if (!projected.ok) {
      this.publish({ ...this.snapshot, message: projected.message });
      return projected;
    }
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await source.bridge.registerRecoveredAncestor(
        recoveredAncestorPayload(projected),
      );
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return historyRecoveryFailure(response.code, response.message, response.diagnostics);
      }
      this.acceptOpenedDocument(response);
      const opened = this.workspace?.isOpen(response.document.documentId) === true;
      if (!opened) {
        const rejection = historyRecoveryFailure(
          "history.recovery.invalid-result",
          "The recovered document could not be opened in the workspace",
        );
        this.publish({ ...this.snapshot, busy: false, message: rejection.message });
        return rejection;
      }
      this.publish({
        ...this.snapshot,
        busy: false,
        message:
          projected.trimStatus === "unknown"
            ? `Recovered ${projected.name} as an independent unsaved tab; trim status not recorded`
            : `Recovered ${projected.name} as an independent unsaved tab; trim marker recorded`,
      });
      this.refresh(true);
      return projected;
    } catch (error) {
      const message = errorMessage(error);
      this.publish({ ...this.snapshot, busy: false, message });
      return historyRecoveryFailure("history.recovery.failed", message);
    }
  }

  /**
   * Inspect one primer link against the source document's recorded History,
   * using only the event-time snapshot. This is a pure read and never consults
   * the live document or mutates any state.
   */
  inspectHistoryPrimer(
    sourceDocumentId: string,
    request: HistoryPrimerOpenRequest,
  ): HistoryPrimerInspectionResult {
    const workspace = this.workspace;
    if (workspace === null || !workspace.isOpen(sourceDocumentId)) {
      return historyRecoveryFailure(
        "history.primer.unavailable",
        "The source document is not open",
      );
    }
    const history = workspace.history(sourceDocumentId);
    if (history === null) {
      return historyRecoveryFailure(
        "history.primer.invalid-history",
        "The source document has no History graph to inspect",
      );
    }
    return inspectHistoryPrimerProjection({ history, request });
  }

  /**
   * Open the records the user ticked. Every returned record becomes its own
   * tab; the first ticked record is selected, and a record the main process
   * could not open is reported instead of vanishing.
   */
  async openSelectedRecords(indices: readonly number[]): Promise<void> {
    const bridge = this.bridge();
    const inspection = this.lifecycle.currentInspection;
    if (bridge === null || inspection === null || this.snapshot.busy || indices.length === 0) {
      return;
    }
    const payload: OpenRecordsPayload = {
      inspectionId: inspection.inspectionId,
      indices: [...indices],
    };
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.openRecords(payload);
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return;
      }
      this.lifecycle.acceptOpenedRecords(response.records);
      this.lifecycle.setInspection(null);
      this.publish({
        ...this.snapshot,
        busy: false,
        inspection: null,
        message: openRecordsMessage(response.records.length, response.failures),
      });
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
    }
  }

  async createGelDocument(
    payload: CreateGelDocumentPayload,
  ): Promise<GelDocumentCreateResponse | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.createGelDocument(payload);
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return response;
      }
      this.publish({ ...this.snapshot, busy: false, message: null });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    }
  }

  async saveGelDocument(
    payload: SaveGelDocumentPayload,
    mode: "save" | "save-as",
  ): Promise<GelDocumentSaveResponse | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response =
        mode === "save"
          ? await bridge.saveGelDocument(payload)
          : await bridge.saveGelDocumentAs(payload);
      this.publish({
        ...this.snapshot,
        busy: false,
        message: response.ok ? null : response.message,
      });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    }
  }

  async closeGelDocument(documentId: string): Promise<boolean> {
    const bridge = this.bridge();
    if (bridge === null) return false;
    try {
      const response = await bridge.closeDocument({ documentId });
      return response.ok || response.code === "unknown-document";
    } catch (error) {
      this.publish({ ...this.snapshot, message: errorMessage(error) });
      return false;
    }
  }

  /**
   * Create a new document through the main-process create channel and seed it
   * into the workspace.
   *
   * The channel is the only creator of a session, so a new document is exactly
   * as saveable as an opened one. Seeding reuses the open path: the descriptor
   * registers on the live authority (or seeds a fresh one), the new document
   * becomes active, its revision is 0, `savedRevision` stays null (so it is
   * dirty) and it has no History until the first edit.
   *
   * `successMessage` is the caller's summary of what it created. The status bar
   * carries it because a dialog that creates and then closes (the assembly
   * wizard) has nowhere else to leave the sentence.
   */
  async createDocument(
    payload: CreateDocumentPayload,
    successMessage?: string,
  ): Promise<DocumentCreateResponse | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.createDocument(payload);
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return response;
      }
      this.acceptOpenedDocument(response, false);
      this.publish({ ...this.snapshot, busy: false, message: successMessage ?? null });
      this.refresh(true);
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    }
  }

  async save(): Promise<void> {
    await this.saveWith("save");
  }
  async saveAs(): Promise<void> {
    await this.saveWith("save-as");
  }

  /**
   * Replace or clear the active document's project-stored hybridization
   * override. Main writes only the project manifest, so no command, undo step
   * or History node is created; the local runtime copy updates so the Add/Edit
   * dialog and the Parameters dialog read one value immediately.
   */
  async setDocumentHybridization(
    policy: HybridizationPolicy | null,
  ): Promise<OperationResponse | null> {
    const bridge = this.bridge();
    const target = this.addressed();
    const runtime = target === null ? undefined : this.runtimes.get(target.documentId);
    if (bridge === null || runtime === undefined || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.setDocumentHybridization({
        documentId: runtime.token,
        policy,
      });
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return response;
      }
      runtime.hybridizationPolicy = policy;
      this.publish({ ...this.snapshot, busy: false, message: null });
      this.refresh(true);
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    }
  }

  private activeSavePayload(): DocumentExportPayload | null {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) return null;
    const runtime = this.runtimes.get(target.documentId);
    if (runtime === undefined) return null;
    const session = workspace.session(target.documentId);
    return {
      documentId: runtime.token,
      document: session.document(),
      history: session.history(),
      formatId: runtime.formatId,
    };
  }

  async exportActive(formatId: DocumentFormatId): Promise<DocumentExportResponse | null> {
    const bridge = this.bridge();
    const base = this.activeSavePayload();
    if (bridge === null || base === null || this.snapshot.busy) return null;
    const payload: DocumentExportPayload = { ...base, formatId };
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.exportDocument(payload);
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return response;
      }
      this.publish({ ...this.snapshot, busy: false, message: null });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    } finally {
      this.refresh(true);
    }
  }

  /**
   * Export the active document's features as tabular text.
   *
   * The renderer builds the exact text with the pure model; main owns the save
   * path and the write. Nothing in the document changes, so this produces no
   * revision, undo entry or History node.
   */
  async exportFeatureData(
    selection: FeatureExportSelection,
  ): Promise<FeatureExportWriteResponse | null> {
    const bridge = this.bridge();
    const base = this.activeSavePayload();
    if (bridge === null || base === null || this.snapshot.busy) return null;
    const result = buildFeatureExport(base.document, selection);
    if (!result.ok) {
      this.publish({ ...this.snapshot, message: result.message });
      return null;
    }
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.writeFeatureExport({
        suggestedFileName: result.plan.suggestedFileName,
        text: result.plan.text,
      });
      this.publish({
        ...this.snapshot,
        busy: false,
        message: response.ok
          ? `Exported ${String(result.plan.rowCount)} features to ${response.fileName}`
          : response.message,
      });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    } finally {
      this.refresh(true);
    }
  }

  /**
   * Export the active document's primers as a tab-delimited order.
   *
   * The renderer builds the exact rows with the pure model; main owns the save
   * path and the write. Nothing in the document changes, so this produces no
   * revision, undo entry or History node. A document with no primers refuses in
   * the message rather than writing an empty order.
   */
  async exportPrimerData(): Promise<PrimerExportWriteResponse | null> {
    const bridge = this.bridge();
    const base = this.activeSavePayload();
    if (bridge === null || base === null || this.snapshot.busy) return null;
    const result = buildPrimerExport(base.document);
    if (!result.ok) {
      this.publish({ ...this.snapshot, message: result.message });
      return null;
    }
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.writePrimerExport({
        suggestedFileName: result.plan.suggestedFileName,
        text: result.plan.text,
      });
      this.publish({
        ...this.snapshot,
        busy: false,
        message: response.ok
          ? `Exported ${String(result.plan.rowCount)} primers to ${response.fileName}`
          : response.message,
      });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    } finally {
      this.refresh(true);
    }
  }

  async exportSelection(formatId: DocumentFormatId): Promise<DocumentExportResponse | null> {
    const bridge = this.bridge();
    const base = this.activeSavePayload();
    // The chooser renders the published document selection; export the same
    // list so a surface-local selection cannot drift from what the user saw.
    const spans = this.snapshot.selection.spans;
    if (bridge === null || base === null || this.snapshot.busy) return null;
    const built = buildSelectionExportDocument(base.document, spans, formatId);
    if (!built.ok) {
      const refusal = documentRefusal(
        built.code === "export-selection.format-unavailable" ||
          built.code === "export-selection.format-incompatible"
          ? "unsupported-format"
          : "invalid-document",
        `${built.code}: ${built.message}`,
        built.diagnostics,
      );
      this.publish({ ...this.snapshot, busy: false, message: built.message });
      return refusal;
    }
    // History describes the source molecule, so the fragment starts without
    // one even though it reuses the source document's session token.
    const payload: DocumentExportPayload = {
      ...base,
      document: built.document,
      history: null,
      formatId,
    };
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.exportDocument(payload);
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return response;
      }
      this.publish({ ...this.snapshot, busy: false, message: null });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    } finally {
      this.refresh(true);
    }
  }

  /** The session-only History display state shared by panes and the menu. */
  historyDisplayState(): HistoryDisplayState {
    return this.historyDisplay;
  }

  /**
   * Replace the scoped History display state. This is UI view state only: it
   * publishes a new snapshot for subscribed panes without refreshing or
   * touching the document authority, revision or dirty state.
   */
  setHistoryDisplayState(next: HistoryDisplayState): void {
    if (next === this.historyDisplay) return;
    this.historyDisplay = next;
    this.publish({ ...this.snapshot });
  }

  /**
   * Copy exactly the History text the scoped pane's display shows, using the
   * full recorded graph and only that `{documentId, paneId}` hidden set.
   */
  async copyHistory(scope: HistoryDisplayScope): Promise<void> {
    const bridge = this.bridge();
    const history = this.historyFor(scope.documentId);
    if (bridge === null || history === null) {
      this.publishStatus("Open a document before copying History");
      return;
    }
    const hiddenEventIds = hiddenEventIdsFor(this.historyDisplay, scope);
    const result = await copyHistoryText(
      history,
      { copyText: (payload) => bridge.copyText(payload) },
      hiddenEventIds.length === 0 ? undefined : { hiddenEventIds },
    );
    this.publishStatus(
      result.ok ? `Copied History text (${String(result.characters)} characters)` : result.message,
    );
  }

  /** Print or export the History-only PDF through main's bounded port. */
  async printHistory(
    payload: HistoryPrintPayload,
    documentId?: string,
  ): Promise<HistoryPrintResponse> {
    const bridge = this.bridge();
    if (bridge === null) {
      const response: HistoryPrintResponse = {
        ok: false,
        code: "history.print-unavailable",
        message: "History printing is not available",
      };
      this.publishStatus(response.message);
      return response;
    }
    const targetDocumentId = documentId ?? this.addressed()?.documentId ?? null;
    const runtime = targetDocumentId === null ? undefined : this.runtimes.get(targetDocumentId);
    try {
      const response = await bridge.printHistory(
        runtime === undefined ? payload : { ...payload, documentId: runtime.token },
      );
      this.publishStatus(
        response.ok
          ? response.mode === "print"
            ? "History print job sent"
            : `Exported History PDF (${String(response.bytes)} bytes)`
          : response.message,
      );
      return response;
    } catch {
      const response: HistoryPrintResponse = {
        ok: false,
        code: "history.print-failed",
        message: "History printing failed",
      };
      this.publishStatus(response.message);
      return response;
    }
  }

  /** Export the scoped pane's display text plus exactly one final newline. */
  async exportHistory(scope: HistoryDisplayScope): Promise<void> {
    const bridge = this.bridge();
    const history = this.historyFor(scope.documentId);
    if (bridge === null || history === null) {
      this.publishStatus("Open a document before exporting History");
      return;
    }
    const hiddenEventIds = hiddenEventIdsFor(this.historyDisplay, scope);
    const runtime = this.runtimes.get(scope.documentId);
    try {
      const response = await bridge.exportHistoryText({
        text: historyExportText(
          history,
          hiddenEventIds.length === 0 ? undefined : { hiddenEventIds },
        ),
        ...(runtime === undefined ? {} : { documentId: runtime.token }),
      });
      this.publishStatus(
        response.ok
          ? `Exported History text (${String(response.characters)} characters)`
          : response.message,
      );
    } catch (error) {
      this.publishStatus(errorMessage(error));
    }
  }

  async exportGuideTsv(plan: {
    readonly suggestedFileName: string;
    readonly text: string;
  }): Promise<CrisprTsvExportResponse | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.exportCrisprTsv({
        suggestedFileName: plan.suggestedFileName,
        text: plan.text,
      });
      this.publish({
        ...this.snapshot,
        busy: false,
        message: response.ok ? null : response.message,
      });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    }
  }

  /** Copy the fragment list the gel view built; the plan never crosses IPC. */
  async copyGelFragmentList(plan: GelFragmentExportPlan): Promise<void> {
    const bridge = this.bridge();
    if (bridge === null) {
      this.publishStatus("Copy Fragment List needs the desktop shell");
      return;
    }
    try {
      const response = await bridge.copyText({ text: plan.text });
      this.publishStatus(
        response.ok
          ? `Copied ${String(plan.rowCount)} fragment row${plan.rowCount === 1 ? "" : "s"}`
          : response.message,
      );
    } catch (error) {
      this.publishStatus(errorMessage(error));
    }
  }

  /** Write the gel fragment list through main's save port. */
  async exportGelFragmentList(
    plan: GelFragmentExportPlan,
  ): Promise<GelFragmentExportResponse | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.exportGelFragments({
        suggestedFileName: plan.suggestedFileName,
        text: plan.text,
      });
      this.publish({
        ...this.snapshot,
        busy: false,
        message: response.ok ? null : response.message,
      });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    } finally {
      this.refresh(true);
    }
  }

  async planBatch(payload: BatchPlanPayload): Promise<BatchPlanResponse | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.planBatchConversion(payload);
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return response;
      }
      this.publish({ ...this.snapshot, busy: false, message: null });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    }
  }

  async runBatch(payload: BatchConvertPayload): Promise<BatchRunResponse | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.runBatchConversion(payload);
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return response;
      }
      this.publish({ ...this.snapshot, busy: false, message: null });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    }
  }

  async planBatchHistoryTrim(
    payload: HistoryTrimPlanPayload,
  ): Promise<HistoryTrimPlanResponse | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.planBatchHistoryTrim(payload);
      this.publish({
        ...this.snapshot,
        busy: false,
        message: response.ok ? null : response.message,
      });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    }
  }

  async saveSelectedBatchHistoryTrim(
    payload: SaveSelectedHistoryTrimPayload,
  ): Promise<SaveSelectedHistoryTrimResponse | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.saveSelectedBatchHistoryTrim(payload);
      this.publish({
        ...this.snapshot,
        busy: false,
        message: response.ok ? null : response.message,
      });
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    }
  }

  async openCollectionEntry(collectionId: string): Promise<DocumentOpenResponse | null> {
    return this.openFromLibrary("collection", { collectionId });
  }

  /**
   * Ask main for one trace file. The response carries bytes and a base name,
   * never a path, and no document state changes.
   */
  async importTrace(): Promise<TraceImportResponse | null> {
    const bridge = this.bridge();
    if (bridge === null) return null;
    try {
      return await bridge.importTrace();
    } catch (error) {
      this.publish({ ...this.snapshot, message: errorMessage(error) });
      return null;
    }
  }

  async openRecentFile(recentId: string): Promise<DocumentOpenResponse | null> {
    return this.openFromLibrary("recent", { recentId });
  }

  async listPrimerLibrary(): Promise<PrimerLibraryListResponse | null> {
    return this.primerLibrary.listPrimerLibrary();
  }

  async addLibraryPrimer(
    payload: PrimerLibraryInput,
  ): Promise<PrimerLibraryMutationResponse | null> {
    return this.primerLibrary.addLibraryPrimer(payload);
  }

  async updateLibraryPrimer(
    payload: PrimerLibraryUpdatePayload,
  ): Promise<PrimerLibraryMutationResponse | null> {
    return this.primerLibrary.updateLibraryPrimer(payload);
  }

  async removeLibraryPrimer(
    payload: PrimerLibraryIdPayload,
  ): Promise<PrimerLibraryMutationResponse | null> {
    return this.primerLibrary.removeLibraryPrimer(payload);
  }

  async importPrimersFromDocument(): Promise<PrimerLibraryImportResponse | null> {
    return this.primerLibrary.importPrimersFromDocument();
  }

  async importPrimerLibraryCsv(): Promise<PrimerLibraryImportResponse | null> {
    return this.primerLibrary.importPrimerLibraryCsv();
  }

  async exportPrimerLibraryCsv(): Promise<PrimerLibraryExportResponse | null> {
    return this.primerLibrary.exportPrimerLibraryCsv();
  }

  private async openFromLibrary(
    kind: "collection" | "recent",
    payload: CollectionIdPayload | RecentIdPayload,
  ): Promise<DocumentOpenResponse | null> {
    const bridge = this.bridge();
    if (bridge === null || this.snapshot.busy) return null;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response =
        kind === "collection"
          ? await bridge.openCollectionEntry(payload as CollectionIdPayload)
          : await bridge.openRecentFile(payload as RecentIdPayload);
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return response;
      }
      const warning = this.acceptOpenedDocument(response);
      this.publish({ ...this.snapshot, busy: false, message: warning });
      this.refresh();
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, busy: false, message: errorMessage(error) });
      return null;
    }
  }

  /** List startup recovery journals as safe display records; no paths cross. */
  async listRecoveryEntries(): Promise<RecoveryListResponse | null> {
    const bridge = this.bridge();
    if (bridge === null) return null;
    try {
      const response = await bridge.listRecoveryEntries();
      if (!response.ok) {
        this.publish({ ...this.snapshot, message: response.message });
      }
      return response;
    } catch (error) {
      this.publish({ ...this.snapshot, message: errorMessage(error) });
      return null;
    }
  }

  /**
   * Restore one service-approved promotable recovery entry. The opened
   * descriptor keeps its saved-target History baseline from the service; the
   * renderer never substitutes the journal graph for it.
   */
  async restoreRecoveryEntry(entry: RecoveryEntry): Promise<RecoveryActionResult> {
    if (entry.action !== "promote") {
      return {
        ok: false,
        message: "Only recovery entries the service approved for promotion can be restored",
      };
    }
    const bridge = this.bridge();
    if (bridge === null) return { ok: false, message: "The desktop bridge is unavailable" };
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response = await bridge.restoreRecoveryEntry({ recoveryId: entry.recoveryId });
      if (!response.ok) {
        this.publish({ ...this.snapshot, busy: false, message: response.message });
        return { ok: false, message: response.message };
      }
      const warning = this.acceptOpenedDocument(response);
      const context = this.documentContext(response.document.documentId);
      if (context !== null) {
        // The restored journal already exists; do not immediately rewrite the
        // identical graph until a real edit changes this signature.
        this.autosaveHandled.set(
          response.document.documentId,
          this.autosaveSignature(context.document, context.fingerprint),
        );
      }
      this.publish({ ...this.snapshot, busy: false, message: warning });
      this.refresh(true);
      return { ok: true };
    } catch (error) {
      const message = errorMessage(error);
      this.publish({ ...this.snapshot, busy: false, message });
      return { ok: false, message };
    }
  }

  /** Discard only a recovery entry the service explicitly approved to discard. */
  async discardRecoveryEntry(entry: RecoveryEntry): Promise<RecoveryActionResult> {
    if (entry.action !== "discard") {
      return {
        ok: false,
        message: "Only recovery entries the service approved for discarding can be discarded",
      };
    }
    const bridge = this.bridge();
    if (bridge === null) return { ok: false, message: "The desktop bridge is unavailable" };
    try {
      const response = await bridge.discardRecoveryEntry({ recoveryId: entry.recoveryId });
      if (!response.ok) {
        this.publish({ ...this.snapshot, message: response.message });
        return { ok: false, message: response.message };
      }
      return { ok: true };
    } catch (error) {
      const message = errorMessage(error);
      this.publish({ ...this.snapshot, message });
      return { ok: false, message };
    }
  }

  /** The dirty document currently waiting in the close dialog, if any. */
  pendingClose(): PendingCloseDocument | null {
    return this.closeRequest;
  }

  /** The dirty open molecule documents, keyed by the workspace document id. */
  private dirtyDocumentIds(): readonly string[] {
    const entries = this.openDocumentsForAutosave();
    if (entries === null) return [];
    const ids: string[] = [];
    for (const entry of entries) {
      if (this.documentContext(entry.documentId)?.dirty === true) {
        ids.push(entry.documentId);
      }
    }
    return ids;
  }

  /** True when at least one open molecule document has unsaved changes. */
  hasDirtyDocuments(): boolean {
    return this.dirtyDocumentIds().length > 0;
  }

  /** How many open molecule documents are dirty, for the whole-window prompt. */
  dirtyDocumentCount(): number {
    return this.dirtyDocumentIds().length;
  }

  /**
   * True when every dirty molecule document has a saved target that a recovery
   * journal can bind to. A pathless dirty document makes recovery impossible.
   */
  canCloseDirtyDocumentsWithRecovery(): boolean {
    return this.dirtyDocumentIds().every(
      (documentId) => this.documentContext(documentId)?.runtime.savedRevision !== null,
    );
  }

  /**
   * Save every dirty molecule document for a whole-window close. The caller
   * closes only after this returns ok, so a failed or superseded save keeps the
   * entire window open with no partial clean state published as success.
   */
  async saveAllForWindowClose(): Promise<WindowCloseBulkOutcome> {
    const ids = this.dirtyDocumentIds();
    for (const documentId of ids) {
      const saved = await this.saveDocumentById(documentId, "save");
      if (!saved.ok) {
        return {
          ok: false,
          message: saved.message ?? "A document could not be saved; the window remains open.",
        };
      }
    }
    if (this.dirtyDocumentIds().length > 0) {
      return {
        ok: false,
        message: "A document changed while saving; the window remains open.",
      };
    }
    return { ok: true };
  }

  /**
   * Journal every dirty saved-target molecule document for a whole-window
   * close. A pathless dirty document refuses the whole action before any
   * journal is written; every response must confirm the captured revision and
   * History fingerprint while the live document still matches it.
   */
  async closeWithRecoveryForWindow(): Promise<WindowCloseBulkOutcome> {
    const ids = this.dirtyDocumentIds();
    if (ids.length === 0) return { ok: true };
    const bridge = this.bridge();
    if (bridge === null) {
      return { ok: false, message: "The desktop bridge is unavailable; the window remains open." };
    }
    const prepared: {
      readonly documentId: string;
      readonly context: OpenDocumentContext;
      readonly baseRevision: number;
      readonly revision: number;
    }[] = [];
    for (const documentId of ids) {
      const context = this.documentContext(documentId);
      if (context === null) {
        return {
          ok: false,
          message:
            "A dirty document could not be prepared for a recovery journal; the window remains open.",
        };
      }
      const baseRevision = context.runtime.savedRevision;
      if (baseRevision === null) {
        return {
          ok: false,
          message:
            "A dirty document has no saved file location yet, so no recovery journal can be written. Save it first.",
        };
      }
      prepared.push({ documentId, context, baseRevision, revision: context.document.revision });
    }
    for (const entry of prepared) {
      let response: DocumentAutosaveResponse;
      try {
        response = await bridge.autosaveDocument({
          documentId: entry.context.runtime.token,
          document: entry.context.document,
          history: entry.context.history,
        });
      } catch (error) {
        return { ok: false, message: errorMessage(error) };
      }
      const failure = this.windowRecoveryFailure(entry, response);
      if (failure !== null) return { ok: false, message: failure };
    }
    return { ok: true };
  }

  private recoveryContextUnchanged(
    entry: {
      readonly documentId: string;
      readonly context: OpenDocumentContext;
      readonly baseRevision: number;
      readonly revision: number;
    },
    current: OpenDocumentContext | null,
  ): boolean {
    if (this.runtimes.get(entry.documentId) !== entry.context.runtime) return false;
    if (current === null) return false;
    if (current.runtime !== entry.context.runtime) return false;
    if (current.dirty !== true) return false;
    if (current.runtime.savedRevision !== entry.baseRevision) return false;
    if (current.document.revision !== entry.revision) return false;
    return current.fingerprint === entry.context.fingerprint;
  }

  private windowRecoveryFailure(
    entry: {
      readonly documentId: string;
      readonly context: OpenDocumentContext;
      readonly baseRevision: number;
      readonly revision: number;
    },
    response: DocumentAutosaveResponse,
  ): string | null {
    const responseFailure = this.recoveryJournalFailure(response, entry, "window");
    if (responseFailure !== null) return responseFailure;
    const current = this.documentContext(entry.documentId);
    if (this.recoveryContextUnchanged(entry, current)) return null;
    return "A document changed while its recovery journal was being written; the window remains open.";
  }

  /** Invalidate every debounced autosave after the window has been cleared to close. */
  clearAutosaveForWindowClose(): void {
    const ids = new Set<string>([
      ...this.autosaveTimers.keys(),
      ...this.autosaveScheduled.keys(),
      ...this.autosaveHandled.keys(),
      ...this.autosaveInFlight.keys(),
    ]);
    for (const documentId of ids) this.clearAutosaveState(documentId);
    this.autosaveTimers.clear();
    this.autosaveScheduled.clear();
    this.autosaveHandled.clear();
    this.autosaveInFlight.clear();
  }

  /**
   * Close a document tab. A clean document closes directly; a dirty one first
   * asks the shell to choose Save, Don't Save, Close with Recovery when a
   * saved target exists, or Cancel without changing its bytes.
   */
  async closeDocument(documentId: string): Promise<void> {
    const context = this.documentContext(documentId);
    if (context === null) return;
    if (context.dirty) {
      this.openCloseRequest(context);
      return;
    }
    await this.closeDocumentNow(documentId);
  }

  async closeActive(): Promise<void> {
    const active = this.activeDocumentId();
    if (active !== null) await this.closeDocument(active);
  }

  /**
   * Close every open molecule document through the safe close path. Dirty
   * documents are prompted one at a time and no document closes until every
   * dirty prompt has been resolved; a cancelled or failed prompt leaves every
   * tab open. The returned promise settles true after the tabs close or false
   * when the sequence is cancelled or a close fails.
   */
  async closeAllDocuments(): Promise<boolean> {
    if (this.closeRequest !== null || this.closeAllSequence !== null) return false;
    const ids = this.snapshot.documents.map((document) => document.documentId);
    if (ids.length === 0) return true;
    this.closeAllSequence = ids;
    this.closeAllResolved = new Set();
    return new Promise<boolean>((resolve) => {
      this.closeAllCompletion = resolve;
      void this.advanceCloseAll().catch((error: unknown) => {
        this.publish({ ...this.snapshot, message: errorMessage(error) });
        this.finishCloseAll(false);
      });
    });
  }

  /** Dismiss the dirty close prompt without closing or saving anything. */
  cancelPendingClose(): void {
    if (this.closeRequest === null) return;
    this.closeRequest = null;
    this.finishCloseAll(false);
    this.publish({ ...this.snapshot });
  }

  /** True while the live document still matches the context a close captures. */
  private saveBaselineUnchanged(before: OpenDocumentContext | null, documentId: string): boolean {
    if (before === null) return false;
    const current = this.documentContext(documentId);
    return current !== null && current.runtime === before.runtime && !current.dirty;
  }

  /**
   * Close the prompted document without saving or journaling. The choice is
   * explicit in the dialog; the saved file bytes and any existing recovery
   * journal are untouched, and unrelated tabs stay open.
   */
  async dontSaveAndClosePending(): Promise<void> {
    const request = this.closeRequest;
    if (request === null || request.busy) return;
    const documentId = request.documentId;
    this.updateCloseRequest({ ...request, busy: true, error: null });
    if (this.closeAllSequence !== null) {
      await this.resolveCloseAllPrompt(documentId);
      return;
    }
    const closed = await this.closeDocumentNow(documentId);
    if (!closed.closed) {
      this.failCloseRequest(
        documentId,
        closed.message ?? "The document could not be closed; it remains open.",
      );
    }
  }

  /** Save the prompted document, then close only after durable save success. */
  async saveAndClosePending(): Promise<void> {
    const request = this.closeRequest;
    if (request === null || request.busy) return;
    const documentId = request.documentId;
    const before = this.documentContext(documentId);
    this.updateCloseRequest({ ...request, busy: true, error: null });
    const saved = await this.saveDocumentById(documentId, "save");
    if (!saved.ok) {
      this.failCloseRequest(
        documentId,
        saved.message ?? "The document could not be saved; it remains open.",
      );
      return;
    }
    if (!this.saveBaselineUnchanged(before, documentId)) {
      this.failCloseRequest(
        documentId,
        "A document changed while it was being saved; it remains open.",
      );
      return;
    }
    if (this.closeAllSequence !== null) {
      await this.resolveCloseAllPrompt(documentId);
      return;
    }
    const closed = await this.closeDocumentNow(documentId);
    if (!closed.closed) {
      this.failCloseRequest(
        documentId,
        closed.message ?? "The saved document could not be closed; it remains open.",
      );
    }
  }

  /**
   * Journal the prompted document and its current History, then close only
   * after the service confirms that exact journal write. A pathless document,
   * a stale target refusal or a failure leaves the tab and bytes open.
   */
  async closeWithRecoveryPending(): Promise<void> {
    const request = this.closeRequest;
    if (request === null || request.busy) return;
    const documentId = request.documentId;
    const prepared = this.prepareRecoveryClose(documentId);
    if (!prepared.ok) {
      this.failCloseRequest(documentId, prepared.message);
      return;
    }
    const { context, bridge, baseRevision } = prepared;
    this.updateCloseRequest({ ...request, busy: true, error: null });
    const revision = context.document.revision;
    const payload = {
      documentId: context.runtime.token,
      document: context.document,
      history: context.history,
    };
    try {
      const response = await bridge.autosaveDocument(payload);
      if (this.runtimes.get(documentId) !== context.runtime) {
        this.failCloseRequest(
          documentId,
          "A document changed while its recovery journal was being written; it remains open.",
        );
        return;
      }
      const failure = this.recoveryJournalFailure(response, { revision, baseRevision }, "document");
      if (failure !== null) {
        this.failCloseRequest(documentId, failure);
        return;
      }
      const current = this.documentContext(documentId);
      if (
        !this.recoveryContextUnchanged({ documentId, context, baseRevision, revision }, current)
      ) {
        this.failCloseRequest(
          documentId,
          "A document changed while its recovery journal was being written; it remains open.",
        );
        return;
      }
      await this.closeAfterRecoveryJournal(documentId);
    } catch (error) {
      this.failCloseRequest(documentId, errorMessage(error));
    }
  }

  /** Close or resolve a journaled recovery prompt, keeping it open on refusal. */
  private async closeAfterRecoveryJournal(documentId: string): Promise<void> {
    if (this.closeAllSequence !== null) {
      await this.resolveCloseAllPrompt(documentId);
      return;
    }
    const closed = await this.closeDocumentNow(documentId);
    if (!closed.closed) {
      this.failCloseRequest(
        documentId,
        closed.message ??
          "The document could not be closed after writing its recovery journal; it remains open.",
      );
    }
  }

  /** The live document and bridge a recovery-close needs, or the explanation why not. */
  private prepareRecoveryClose(documentId: string):
    | {
        readonly ok: true;
        readonly context: OpenDocumentContext;
        readonly bridge: SlapGeneBridge;
        readonly baseRevision: number;
      }
    | { readonly ok: false; readonly message: string } {
    const context = this.documentContext(documentId);
    const bridge = this.bridge();
    if (context === null || bridge === null) {
      return {
        ok: false,
        message: "The document could not be prepared for a recovery journal; it remains open.",
      };
    }
    const baseRevision = context.runtime.savedRevision;
    if (baseRevision === null) {
      return {
        ok: false,
        message:
          "This document has no saved file location yet, so no recovery journal can be written. Save it first.",
      };
    }
    return { ok: true, context, bridge, baseRevision };
  }

  /** The refusal or mismatch that keeps a recovery close open, or null when confirmed. */
  private recoveryJournalFailure(
    response: DocumentAutosaveResponse,
    entry: { readonly revision: number; readonly baseRevision: number },
    scope: "document" | "window",
  ): string | null {
    if (!response.ok) return response.message;
    if (!response.journaled || response.reason !== "journal-written") {
      return scope === "window"
        ? "No recovery journal was written because a document matches its saved file; the window remains open."
        : "No recovery journal was written because the document matches its saved file; it remains open.";
    }
    if (response.revision !== entry.revision || response.baseRevision !== entry.baseRevision) {
      return scope === "window"
        ? "The recovery journal did not confirm the current document revision; the window remains open."
        : "The recovery journal did not confirm the current document revision; it remains open.";
    }
    return null;
  }

  private openCloseRequest(context: OpenDocumentContext): void {
    this.updateCloseRequest({
      documentId: context.document.documentId,
      documentName: context.document.name,
      busy: false,
      error: null,
      canCloseWithRecovery: context.runtime.savedRevision !== null,
    });
  }

  private failCloseRequest(documentId: string, message: string): void {
    const current = this.closeRequest;
    if (current === null || current.documentId !== documentId) {
      this.publish({ ...this.snapshot, message });
      return;
    }
    this.updateCloseRequest({ ...current, busy: false, error: message }, message);
  }

  private updateCloseRequest(next: PendingCloseDocument, message?: string): void {
    this.closeRequest = next;
    this.publish({ ...this.snapshot, ...(message === undefined ? {} : { message }) });
  }

  /** Close one session and drop its workspace state; no prompt involved. */
  private async closeDocumentNow(
    documentId: string,
  ): Promise<{ readonly closed: boolean; readonly message: string | null }> {
    const bridge = this.bridge();
    const runtime = this.runtimes.get(documentId);
    const workspace = this.workspace;
    if (bridge === null || workspace === null || runtime === undefined) {
      return { closed: false, message: null };
    }
    try {
      const response = await bridge.closeDocument({ documentId: runtime.token });
      if (!response.ok && response.code !== "unknown-document") {
        this.publish({ ...this.snapshot, message: response.message });
        return { closed: false, message: response.message };
      }
      this.clearAutosaveState(documentId);
      if (this.closeRequest?.documentId === documentId) {
        this.closeRequest = null;
      }
      this.lifecycle.close(documentId);
      this.surfaceRegistry.forgetAddressedDocument(documentId);
      this.refresh();
      return { closed: true, message: null };
    } catch (error) {
      const message = errorMessage(error);
      this.publish({ ...this.snapshot, message });
      return { closed: false, message };
    }
  }

  /**
   * Advance a Close All sequence: prompt the next unresolved dirty document,
   * then close every still-open document only after all dirty prompts resolved.
   */
  private async advanceCloseAll(): Promise<void> {
    const sequence = this.closeAllSequence;
    if (sequence === null) return;
    for (const documentId of sequence) {
      if (this.closeAllResolved.has(documentId)) continue;
      const context = this.documentContext(documentId);
      if (context !== null && context.dirty) {
        this.openCloseRequest(context);
        return;
      }
    }
    let allClosed = true;
    for (const documentId of sequence) {
      if (this.documentContext(documentId) === null) continue;
      const closed = await this.closeDocumentNow(documentId);
      if (!closed.closed) {
        allClosed = false;
        if (closed.message === null) {
          this.publish({
            ...this.snapshot,
            message: "A document could not be closed; it remains open.",
          });
        }
        break;
      }
    }
    this.finishCloseAll(allClosed);
  }

  /** Mark one prompted document resolved and resume the Close All sequence. */
  private async resolveCloseAllPrompt(documentId: string): Promise<void> {
    if (this.closeAllSequence === null) return;
    this.closeAllResolved.add(documentId);
    this.closeRequest = null;
    this.publish({ ...this.snapshot });
    await this.advanceCloseAll();
  }

  /** End the active Close All sequence and settle its caller's promise. */
  private finishCloseAll(completed: boolean): void {
    this.closeAllSequence = null;
    this.closeAllResolved = new Set();
    const settle = this.closeAllCompletion;
    this.closeAllCompletion = null;
    settle?.(completed);
  }

  activate(documentId: string): void {
    this.lifecycle.activate(documentId);
  }

  setActivePanel(panel: DocumentPanel): void {
    if (this.snapshot.activePanel === panel) return;
    this.publish({ ...this.snapshot, activePanel: panel });
    this.refresh(true);
  }

  undo(): boolean {
    const target = this.addressed();
    if (target === null) return false;
    this.workspace?.undo(target.documentId);
    this.refresh(true);
    return true;
  }

  redo(): boolean {
    const target = this.addressed();
    if (target === null) return false;
    this.workspace?.redo(target.documentId);
    this.refresh(true);
    return true;
  }

  /**
   * Trim every branch of the addressed project document's History to
   * `ancestorLevels` generations behind the current event and each branch
   * head. Core owns the retention contract; the molecular document, revision,
   * molecular undo/redo stacks and session-only hide/show state are untouched.
   * An accepted action refreshes the snapshot so project History dirty state
   * follows the persisted graph.
   */
  trimHistoryByDepth(ancestorLevels: number): HistoryManagementResult {
    const context = this.projectHistoryContext();
    if (!context.ok) return context.result;
    if (!Number.isSafeInteger(ancestorLevels) || ancestorLevels < 0) {
      return historyManagementFailure(
        "invalid-input",
        null,
        "Ancestor levels must be a non-negative safe integer",
      );
    }
    return this.acceptHistoryManagement(
      context.authority.trimHistoryByDepth(context.documentId, ancestorLevels),
      "The document authority refused to trim History",
    );
  }

  /**
   * Erase one selected History operation and its exclusive ancestors from the
   * addressed project document. Core refuses an unknown event or one whose
   * removal would drop current-state dependencies; the molecular document,
   * revision, molecular undo/redo and hide/show state are untouched.
   */
  eraseHistoryEventAndAncestors(eventId: string): HistoryManagementResult {
    const context = this.projectHistoryContext();
    if (!context.ok) return context.result;
    if (eventId.trim().length === 0) {
      return historyManagementFailure("invalid-input", null, "Choose a History operation to erase");
    }
    return this.acceptHistoryManagement(
      context.authority.eraseHistoryEventAndAncestors(context.documentId, eventId),
      "The document authority refused to erase the History operation",
    );
  }

  /**
   * Erase the addressed project document's entire History to null. The
   * molecular document, revision, molecular undo/redo and hide/show state are
   * untouched; management undo restores the previous graph.
   */
  eraseHistory(): HistoryManagementResult {
    const context = this.projectHistoryContext();
    if (!context.ok) return context.result;
    return this.acceptHistoryManagement(
      context.authority.eraseHistory(context.documentId),
      "The document authority refused to erase History",
    );
  }

  /** Undo the last project History-management action, molecular state intact. */
  undoHistoryManagement(): HistoryManagementResult {
    const context = this.projectHistoryContext();
    if (!context.ok) return context.result;
    return this.acceptHistoryManagement(
      context.authority.undoHistoryManagement(context.documentId),
      "The document authority refused to undo the History-management action",
    );
  }

  /** Redo the last undone project History-management action. */
  redoHistoryManagement(): HistoryManagementResult {
    const context = this.projectHistoryContext();
    if (!context.ok) return context.result;
    return this.acceptHistoryManagement(
      context.authority.redoHistoryManagement(context.documentId),
      "The document authority refused to redo the History-management action",
    );
  }

  /** True when the addressed project document has a management action to undo. */
  canUndoHistoryManagement(): boolean {
    const context = this.projectHistoryContext();
    return context.ok && context.authority.canUndoHistoryManagement(context.documentId);
  }

  /** True when the addressed project document has an undone management action to redo. */
  canRedoHistoryManagement(): boolean {
    const context = this.projectHistoryContext();
    return context.ok && context.authority.canRedoHistoryManagement(context.documentId);
  }

  selectAll(): boolean {
    const target = this.addressed();
    if (target === null) return false;
    const length = this.workspace?.document(target.documentId).residues.length ?? 0;
    if (length === 0) return false;
    const spans = [{ kind: "range" as const, start: 0, end: length }];
    if (!this.applyViewSelection(target, { kind: "ranges", spans })) {
      this.workspace?.selectRange(target.documentId, target.surfaceId, spans);
    }
    this.refresh(true);
    return true;
  }

  /**
   * Show a Sanger trace's already-computed comparison in OVE's own alignment
   * view. The adapter projects the run and the surface opens the tab; the shell
   * only resolves which mounted surface of the reference owns it. Returns a
   * named message when the reference has no surface or the run is refused.
   *
   * The run is OVE/Redux view state: nothing here edits, revises, saves or adds
   * a History event for the reference document.
   */
  showTraceAlignment(alignment: TraceAlignment, reference: MoleculeDocument): string | null {
    const handle = this.alignmentSurface(reference.documentId);
    if (handle === null) {
      return `No ${reference.name} surface is mounted: show the reference's Map or Sequence view, then show the trace again.`;
    }
    const projected = alignmentRunFromTrace({
      // One panel and one run per reference + trace, so showing it again
      // updates the existing tab instead of stacking duplicates.
      runId: `sanger:${reference.documentId}:${alignment.traceName}`,
      reference,
      trace: alignment,
      surfaceId: handle.surfaceId,
    });
    if (!projected.ok) return `${projected.code}: ${projected.message}`;
    try {
      handle.showAlignment(projected.run);
    } catch (error) {
      if (error instanceof SurfaceDisposedError) {
        this.surfaceRegistry.forgetSurface(handle.surfaceId);
        return "The reference's view closed before the alignment could be shown: reopen it and try again.";
      }
      throw error;
    }
    this.refresh(true);
    return null;
  }

  /** A mounted surface of one document, preferring the addressed pane. */
  private alignmentSurface(documentId: string): OveSurfaceHandle | null {
    return this.surfaceRegistry.alignmentSurface(documentId);
  }

  insertAnchor(): boolean {
    const target = this.addressed();
    if (target === null) return false;
    const caret = this.insertCaret(target);
    if (!this.applyViewSelection(target, { kind: "caret", position: caret })) {
      this.workspace?.setCaret(target.documentId, target.surfaceId, caret);
    }
    this.refresh(true);
    return true;
  }

  /** The caret the insert anchor lands on, clamped into the molecule. */
  private insertCaret(target: { readonly documentId: string; readonly surfaceId: string }): number {
    const selection = this.workspace?.selection(target.documentId, target.surfaceId);
    const length = this.workspace?.document(target.documentId).residues.length ?? 0;
    const first = selection?.spans[0];
    const position = first !== undefined ? first.end : (selection?.caret ?? length);
    return Math.min(position, length);
  }

  deleteSelection(): boolean {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) return false;
    const selection = workspace.selection(target.documentId, target.surfaceId);
    const ranges = selection.spans.filter(
      (span): span is { readonly kind: "range"; readonly start: number; readonly end: number } =>
        span.kind === "range" && span.end > span.start,
    );
    if (ranges.length === 0) return false;
    const edits: MutationOperation[] = [...ranges]
      .sort((left, right) => right.start - left.start)
      .map((span) => ({ kind: "delete" as const, span }));
    const operation: MutationOperation =
      edits.length === 1 && edits[0] !== undefined ? edits[0] : { kind: "compound", edits };
    workspace.submitOperation(target.documentId, target.surfaceId, operation);
    this.refresh(true);
    return true;
  }

  /**
   * Trim and extend the ends of a linear DNA document with one `compound`
   * command (deletes, then inserts), so History records one node and one undo
   * restores the exact residue and annotation state.
   *
   * The command and its preview come from `planDnaEnds`, which applies the
   * command's own edits through core; this method therefore holds no splice or
   * feature arithmetic. A circular document, an out-of-range trim, an invalid
   * addition or an empty result is refused by name before a command exists, and
   * a draft that changes nothing is skipped so it cannot add an empty History
   * node.
   */
  editDnaEnds(draft: DnaEndsDraft): DnaEndsWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "dna-ends.no-document",
        message: "Open a DNA document before editing its ends",
      };
    }
    const plan = planDnaEnds(workspace.document(target.documentId), draft);
    if (!plan.ok) return plan;
    if (!plan.changed || plan.operation === null) return { ok: true, changed: false };
    const result = workspace.submitOperation(target.documentId, target.surfaceId, plan.operation);
    this.refresh(true);
    if (result.status !== "accepted") {
      const diagnostic =
        result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
      return {
        ok: false,
        code: "refused",
        message: diagnostic?.message ?? "The document authority refused the end edit",
      };
    }
    return { ok: true, changed: true };
  }

  addressedSurfaceId(): string | null {
    return this.surfaceRegistry.addressedSurfaceId();
  }

  /**
   * Write a table-driven selection through the core authority. The OVE view is
   * updated when the selection is representable as one selectionLayer; a joined
   * multi-span selection is still authoritative in core, so the adapter
   * conversion refusal must not drop it. `panel` targets the named map or
   * sequence surface instead of whichever panel was last active.
   */
  selectSpans(spans: readonly Span[], panel: DocumentPanel = this.snapshot.activePanel): boolean {
    const target = this.addressed();
    if (target === null) return false;
    const surfaceId = this.resolveSurface(target.documentId, panel);
    return this.writeSelectionOnSurface({ documentId: target.documentId, surfaceId }, spans);
  }

  /** Apply validated selection spans and reveal the selection in the active view. */
  selectRangeSpans(spans: readonly Span[]): boolean {
    const target = this.addressed();
    if (target === null) return false;
    const applied = this.writeSelectionOnSurface(target, spans);
    if (!applied) return false;
    this.reveal(target.documentId, this.snapshot.activePanel);
    return true;
  }

  /**
   * Move the addressed document's caret to a 0-based residue offset and reveal
   * it. A selection-only write: no document revision, History node or undo step
   * is created.
   */
  goToPosition(position: number): boolean {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) return false;
    const length = workspace.document(target.documentId).residues.length;
    if (!Number.isSafeInteger(position) || position < 0 || position > length) return false;
    this.applyViewSelection(target, null);
    if (!this.applyViewSelection(target, { kind: "caret", position })) {
      workspace.setCaret(target.documentId, target.surfaceId, position);
    }
    this.refresh(true);
    this.reveal(target.documentId, this.snapshot.activePanel);
    return true;
  }

  /**
   * Replace the current selection with the residues its range spans do not
   * cover. This is a selection-only update over half-open core spans: the
   * document revision, History and saved bytes are untouched.
   */
  invertSelection(): boolean {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) return false;
    const length = workspace.document(target.documentId).residues.length;
    const selection = workspace.selection(target.documentId, target.surfaceId);
    const ranges = selection.spans
      .filter(
        (span): span is { readonly kind: "range"; readonly start: number; readonly end: number } =>
          span.kind === "range" && span.end > span.start,
      )
      .sort((left, right) => left.start - right.start);
    if (ranges.length === 0) return false;
    const complement: Span[] = [];
    let cursor = 0;
    for (const range of ranges) {
      if (range.start > cursor) {
        complement.push({ kind: "range", start: cursor, end: range.start });
      }
      cursor = Math.max(cursor, range.end);
    }
    if (cursor < length) {
      complement.push({ kind: "range", start: cursor, end: length });
    }
    return this.writeSelectionOnSurface(target, complement);
  }

  private writeSelectionOnSurface(
    surface: { readonly documentId: string; readonly surfaceId: string },
    spans: readonly Span[],
  ): boolean {
    const workspace = this.workspace;
    if (workspace === null) return false;
    const ranges = spans.filter(
      (span): span is { readonly kind: "range"; readonly start: number; readonly end: number } =>
        span.kind === "range" && span.end > span.start,
    );
    // OVE mirrors its view selection back into core. Clear the view before the
    // authoritative write; clearing afterwards would erase a joined core
    // selection that OVE's single selection layer cannot represent.
    this.applyViewSelection(surface, null);
    const result =
      ranges.length === 0
        ? workspace.clearSelection(surface.documentId, surface.surfaceId)
        : workspace.selectRange(surface.documentId, surface.surfaceId, ranges);
    if (result.status === "accepted" && ranges.length > 0) {
      this.applyViewSelection(surface, { kind: "ranges", spans: ranges });
    }
    this.refresh(true);
    return result.status === "accepted";
  }

  updateFeature(feature: Feature): boolean {
    return this.submitTableOperation({
      kind: "update-feature",
      featureId: feature.id,
      feature,
    });
  }

  removeFeature(featureId: string): boolean {
    return this.submitTableOperation(buildRemoveFeatureOperation(featureId));
  }

  /**
   * Add one translation as a single `add-translation` command. The document
   * session mints the translation id, so the store never invents an identity
   * and the command is undoable and recorded in History like any other
   * annotation transaction.
   *
   * The dialog recomputed the residues against the residues it captured. When
   * the document sequence has changed since, the source and residues are stale
   * and the command is refused by name instead of translating different bases.
   */
  addTranslation(draft: TranslationDraft): TranslationWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before adding a translation",
      };
    }
    const document = workspace.document(target.documentId);
    if (document.molecule === "protein") {
      return {
        ok: false,
        code: "not-nucleotide",
        message: `A translation needs a nucleotide document; ${document.name} is ${document.molecule.toUpperCase()}`,
      };
    }
    if (document.residues !== draft.documentResidues) {
      return {
        ok: false,
        code: "changed",
        message:
          "The document sequence changed after the source was chosen; run Add Translation again",
      };
    }
    const id = workspace.session(target.documentId).nextAnnotationId("translation");
    const plan = planAddTranslation(document, draft, id);
    if (!plan.ok) {
      return { ok: false, code: "refused", message: `${plan.code}: ${plan.message}` };
    }
    if (!plan.changed) return { ok: true, translationId: id };
    const submitted = this.submitTranslationOperation(plan.operation);
    return submitted.ok ? { ok: true, translationId: id } : submitted;
  }

  /**
   * Update one translation as a single `update-translation` command. A save
   * that changes nothing submits no command, so it cannot add an empty History
   * node; the model preserves the recorded metadata object on a real edit.
   */
  editTranslation(translationId: string, draft: TranslationDraft): TranslationWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before editing a translation",
      };
    }
    const document = workspace.document(target.documentId);
    const existing = document.translations.find((translation) => translation.id === translationId);
    if (existing === undefined) {
      return {
        ok: false,
        code: "missing",
        message: "The translation is no longer in the document; run Edit Translation again",
      };
    }
    if (document.residues !== draft.documentResidues) {
      return {
        ok: false,
        code: "changed",
        message:
          "The document sequence changed after the source was chosen; run Edit Translation again",
      };
    }
    const plan = planUpdateTranslation(document, translationId, draft);
    if (!plan.ok) {
      return plan.code === "translation.not-found"
        ? {
            ok: false,
            code: "missing",
            message: "The translation is no longer in the document; run Edit Translation again",
          }
        : { ok: false, code: "refused", message: `${plan.code}: ${plan.message}` };
    }
    if (!plan.changed) return { ok: true, translationId };
    const submitted = this.submitTranslationOperation(plan.operation);
    return submitted.ok ? { ok: true, translationId } : submitted;
  }

  /** Remove one translation as a single `remove-translation` command. */
  removeTranslation(translationId: string): TranslationWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before removing a translation",
      };
    }
    const document = workspace.document(target.documentId);
    const plan = planRemoveTranslation(document, translationId);
    if (!plan.ok) {
      return {
        ok: false,
        code: "missing",
        message: "The translation is no longer in the document; nothing was removed",
      };
    }
    const submitted = this.submitTranslationOperation(plan.operation);
    return submitted.ok ? { ok: true, translationId } : submitted;
  }

  /**
   * Set the document's Dam/Dcm/EcoKI flags as one `set-methylation` command.
   *
   * The core authority commits a new revision and History node even when the
   * flags are identical, so an unchanged combination is skipped here before a
   * command exists. A real change is one undo and one History node; the dialog
   * additionally disables Apply for the unchanged case.
   */
  setMethylation(flags: MethylationFlags): MethylationWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a DNA document before editing methylation",
      };
    }
    const document = workspace.document(target.documentId);
    const guard = methylationGuard(document);
    if (guard !== null) return guard;
    if (methylationFlagsEqual(document.methylation, flags)) {
      return { ok: true, changed: false };
    }
    const result = workspace.submitOperation(
      target.documentId,
      `${target.documentId}::tables`,
      buildSetMethylationOperation(flags),
    );
    this.refresh(true);
    if (result.status !== "accepted") {
      const diagnostic =
        result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
      return {
        ok: false,
        code: "refused",
        message: diagnostic?.message ?? "The document authority refused the methylation command",
      };
    }
    return { ok: true, changed: true };
  }

  /**
   * Commit the Info panel's document properties as one
   * `set-document-properties` command.
   *
   * The command carries the optional rename only when it changes the document
   * name; the core authority then owns the single revision, History node and
   * undo step. A refusal returns the authority's first error so the form keeps
   * the draft and shows that message.
   */
  setDocumentProperties(
    properties: DocumentProperties,
    name?: string,
  ): SetDocumentPropertiesResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before editing its properties",
      };
    }
    const document = workspace.document(target.documentId);
    const operation: MutationOperation =
      name === undefined || name === document.name
        ? { kind: "set-document-properties", properties }
        : { kind: "set-document-properties", name, properties };
    const result = workspace.submitOperation(
      target.documentId,
      `${target.documentId}::info`,
      operation,
    );
    this.refresh(true);
    if (result.status === "accepted") {
      return { ok: true };
    }
    const diagnostic =
      result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
    return {
      ok: false,
      code: "refused",
      message: diagnostic?.message ?? "The document authority refused the property change",
    };
  }

  /**
   * Add one feature as a single `add-feature` command. The document session
   * mints the feature id, so the store never invents an identity and the
   * command is undoable and recorded in History like any other transaction.
   *
   * The dialog built the location against the residues it captured. When the
   * document sequence has changed since, the location is stale and the command
   * is refused by name instead of writing a feature over different bases.
   */
  addFeature(draft: FeatureEditDraft): FeatureWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before adding a feature",
      };
    }
    const document = workspace.document(target.documentId);
    if (document.residues !== draft.documentResidues) {
      return {
        ok: false,
        code: "changed",
        message:
          "The document sequence changed after the location was chosen; run Add Feature again",
      };
    }
    const id = workspace.session(target.documentId).nextAnnotationId("feature");
    const feature = buildAddedFeature(draft, id);
    const submitted = this.submitFeatureOperation(buildAddFeatureOperation(feature));
    return submitted.ok ? { ok: true, featureId: id } : submitted;
  }

  /**
   * Duplicate one feature as a single `add-feature` command. The copy carries
   * the same authored fields and gets a fresh session-minted id; the original
   * remains untouched and one undo removes the copy.
   */
  duplicateFeature(featureId: string): FeatureWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before duplicating a feature",
      };
    }
    const document = workspace.document(target.documentId);
    const existing = document.features.find((feature) => feature.id === featureId);
    if (existing === undefined) {
      return {
        ok: false,
        code: "missing",
        message: "The selected feature is no longer in the document",
      };
    }
    const id = workspace.session(target.documentId).nextAnnotationId("feature");
    const copy = buildDuplicatedFeature(existing, id);
    const submitted = this.submitFeatureOperation(buildAddFeatureOperation(copy));
    return submitted.ok ? { ok: true, featureId: id } : submitted;
  }

  /**
   * Features ▸ Import Features…. Main picks a GFF3/BED track, resolves each
   * sequence id against the open documents and returns the features; this
   * method applies one group as one `compound` of `add-feature` edits, so a
   * track of fifty records is one revision, one History node and one undo.
   *
   * Feature ids from the track file are reminted per target: a GFF3 id is a
   * line number, and importing the same track twice must not collide. Nothing
   * is converted here; the science reader already produced core features.
   */
  async importFeatures(): Promise<FeatureImportResult> {
    const context = this.importContext();
    if (context === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a DNA document before importing features",
      };
    }
    const { bridge, target, workspace, runtime } = context;
    this.publish({ ...this.snapshot, busy: true, message: null });
    try {
      const response: ImportFeaturesResponse = await bridge.importFeatures({
        documentId: runtime.token,
      });
      if (!response.ok) {
        this.publish({
          ...this.snapshot,
          busy: false,
          status: "idle",
          message: response.message,
        });
        return { ok: false, code: response.code, message: response.message };
      }
      let groups = 0;
      let features = 0;
      for (const group of response.groups) {
        const imported = this.importFeatureGroup(workspace, target, group);
        if (!imported.ok) {
          this.publish({
            ...this.snapshot,
            busy: false,
            status: "error",
            message: imported.message,
          });
          return { ok: false, code: "refused", message: imported.message };
        }
        groups += 1;
        features += imported.count;
      }
      this.refresh(true);
      this.publish({
        ...this.snapshot,
        busy: false,
        status: "idle",
        message: importSummary(features, response.fileName, groups, response.ignored),
      });
      return {
        ok: true,
        fileName: response.fileName,
        groups,
        features,
        ignored: response.ignored,
        warnings: response.diagnostics.filter((entry) => entry.severity === "warning").length,
      };
    } catch (error) {
      const message = errorMessage(error);
      this.publish({ ...this.snapshot, busy: false, status: "error", message });
      return { ok: false, code: "failed", message };
    }
  }

  /** The bridge, target, workspace and runtime an import needs, or null. */
  private importContext(): {
    readonly bridge: SlapGeneBridge;
    readonly target: { readonly documentId: string; readonly surfaceId: string };
    readonly workspace: DocumentWorkspace;
    readonly runtime: DocumentRuntime;
  } | null {
    const bridge = this.bridge();
    const target = this.addressed();
    const workspace = this.workspace;
    const runtime = target === null ? undefined : this.runtimes.get(target.documentId);
    if (bridge === null || target === null || workspace === null || runtime === undefined) {
      return null;
    }
    return { bridge, target, workspace, runtime };
  }

  /** Apply one imported group as one compound command. */
  private importFeatureGroup(
    workspace: DocumentWorkspace,
    target: { readonly documentId: string; readonly surfaceId: string },
    group: ImportedFeatureGroup,
  ):
    | { readonly ok: true; readonly count: number }
    | { readonly ok: false; readonly message: string } {
    if (group.features.length === 0) return { ok: true, count: 0 };
    const edits = group.features.map((feature) => ({
      kind: "add-feature" as const,
      feature: {
        ...feature,
        id: workspace.session(target.documentId).nextAnnotationId("feature"),
      },
    }));
    const result = workspace.submitOperation(target.documentId, target.surfaceId, {
      kind: "compound",
      edits,
    });
    if (result.status === "accepted") return { ok: true, count: edits.length };
    const primary =
      result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
    return {
      ok: false,
      message: primary?.message ?? "The document authority refused the imported features",
    };
  }

  /**
   * Update one feature as a single `update-feature` command.
   *
   * The location is whatever the dialog model built: one segment, a join of
   * several segments, or the two segments of a circular wrap. The model owns
   * segment ordering and overlap checks, so the store writes the location it is
   * given and lets the authority's `featureIssues` validate the result.
   */
  editFeature(featureId: string, draft: FeatureEditDraft): FeatureWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before editing a feature",
      };
    }
    const document = workspace.document(target.documentId);
    const existing = document.features.find((feature) => feature.id === featureId);
    if (existing === undefined) {
      return {
        ok: false,
        code: "missing",
        message: "The feature is no longer in the document; run Edit Feature again",
      };
    }
    if (document.residues !== draft.documentResidues) {
      return {
        ok: false,
        code: "changed",
        message:
          "The document sequence changed after the location was chosen; run Edit Feature again",
      };
    }
    if (!locationsEqual(existing.location, draft.baseLocation)) {
      return {
        ok: false,
        code: "changed",
        message: "The feature's location changed after the dialog opened; run Edit Feature again",
      };
    }
    const feature = buildUpdatedFeature(existing, draft);
    const submitted = this.submitFeatureOperation(buildUpdateFeatureOperation(feature));
    return submitted.ok ? { ok: true, featureId } : submitted;
  }

  /**
   * Recolour one feature through `update-feature` with every other field taken
   * from the authority, so a stale dialog copy cannot revert a concurrent edit
   * and the location is untouched.
   */
  setFeatureColor(featureId: string, rawColor: string): FeatureWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before changing a feature colour",
      };
    }
    const document = workspace.document(target.documentId);
    const existing = document.features.find((feature) => feature.id === featureId);
    if (existing === undefined) {
      return {
        ok: false,
        code: "missing",
        message: "The feature is no longer in the document; run Feature Color again",
      };
    }
    const colour = normaliseFeatureColor(rawColor);
    if (!colour.ok) {
      return { ok: false, code: "refused", message: colour.message };
    }
    const feature = buildUpdatedFeature(existing, {
      name: existing.name,
      type: existing.type,
      strand: existing.strand,
      location: existing.location,
      color: colour.color,
      qualifiers: existing.qualifiers,
      baseLocation: existing.location,
      documentResidues: document.residues,
    });
    const submitted = this.submitFeatureOperation(buildUpdateFeatureOperation(feature));
    return submitted.ok ? { ok: true, featureId } : submitted;
  }

  updatePrimer(primer: Primer): boolean {
    return this.submitTableOperation({
      kind: "update-primer",
      primerId: primer.id,
      primer,
    });
  }

  removePrimer(primerId: string): boolean {
    return this.submitPrimerOperation(buildRemovePrimerOperation(primerId)).ok;
  }

  /**
   * Add one manual primer as a single `add-primer` command. The document session
   * mints the primer id, so the store never invents an identity and the command
   * is undoable and recorded in History like any other primer transaction.
   *
   * The dialog computed the binding site against the residues it captured; when
   * the document sequence has changed since, the site is stale and the command
   * is refused by name instead of binding a primer to the wrong bases.
   */
  addPrimer(draft: PrimerEditDraft): PrimerWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a DNA document before adding a primer",
      };
    }
    const document = workspace.document(target.documentId);
    if (document.molecule !== "dna") {
      return {
        ok: false,
        code: "not-dna",
        message: `Primer management needs a DNA document; ${document.name} is ${document.molecule.toUpperCase()}`,
      };
    }
    if (draft.site === null) {
      return {
        ok: false,
        code: "no-site",
        message: "Choose the binding site for the primer before adding it",
      };
    }
    if (!siteMatchesSequence(draft.site, draft.sequence)) {
      return {
        ok: false,
        code: "changed",
        message:
          "The binding site was found for a different sequence; run Add Primer again after the check finishes",
      };
    }
    if (document.residues !== draft.documentResidues) {
      return {
        ok: false,
        code: "changed",
        message: "The document sequence changed after the site was found; run Add Primer again",
      };
    }
    const id = workspace.session(target.documentId).nextAnnotationId("primer");
    const primer = buildAddedPrimer(draft, id, new Date().toISOString());
    const submitted = this.submitPrimerOperation(buildAddPrimerOperation(primer));
    return submitted.ok ? { ok: true, primerId: id } : submitted;
  }

  /**
   * Update one primer as a single `update-primer` command. A name, description
   * or colour edit leaves the sequence and the stored binding site alone; a
   * sequence edit needs a site found against the current residues, and the
   * binding site is then rewritten from it.
   */
  editPrimer(primerId: string, draft: PrimerEditDraft): PrimerWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a DNA document before editing a primer",
      };
    }
    const document = workspace.document(target.documentId);
    const existing = document.primers.find((primer) => primer.id === primerId);
    if (existing === undefined) {
      return {
        ok: false,
        code: "missing",
        message: "The primer is no longer in the document; run Edit Primer again",
      };
    }
    if (draft.sequence !== existing.sequence) {
      if (document.molecule !== "dna") {
        return {
          ok: false,
          code: "not-dna",
          message: `Primer management needs a DNA document; ${document.name} is ${document.molecule.toUpperCase()}`,
        };
      }
      if (draft.site === null) {
        return {
          ok: false,
          code: "no-site",
          message: "Choose the binding site for the new sequence before applying the edit",
        };
      }
      if (!siteMatchesSequence(draft.site, draft.sequence)) {
        return {
          ok: false,
          code: "changed",
          message:
            "The binding site was found for a different sequence; run Edit Primer again after the check finishes",
        };
      }
      if (document.residues !== draft.documentResidues) {
        return {
          ok: false,
          code: "changed",
          message: "The document sequence changed after the site was found; run Edit Primer again",
        };
      }
    }
    const primer = buildUpdatedPrimer(existing, draft);
    const submitted = this.submitPrimerOperation(buildUpdatePrimerOperation(primer));
    return submitted.ok ? { ok: true, primerId } : submitted;
  }

  /**
   * Recolour one primer through `update-primer` with every other field taken
   * from the authority, so a stale dialog copy cannot revert a concurrent edit.
   */
  setPrimerColor(primerId: string, rawColor: string): PrimerWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before changing a primer colour",
      };
    }
    const document = workspace.document(target.documentId);
    const existing = document.primers.find((primer) => primer.id === primerId);
    if (existing === undefined) {
      return {
        ok: false,
        code: "missing",
        message: "The primer is no longer in the document; run Primer Color again",
      };
    }
    const colour = normalisePrimerColor(rawColor);
    if (!colour.ok) {
      return { ok: false, code: "refused", message: colour.message };
    }
    const primer = buildUpdatedPrimer(existing, {
      name: existing.name,
      sequence: existing.sequence,
      notes: existing.notes,
      color: colour.color,
      phosphorylated5Prime: existing.phosphorylated5Prime,
      site: null,
      documentResidues: document.residues,
    });
    const submitted = this.submitPrimerOperation(buildUpdatePrimerOperation(primer));
    return submitted.ok ? { ok: true, primerId } : submitted;
  }

  /**
   * Change the active DNA document's topology through exactly one
   * `set-topology` command, so one apply is one History node and one undo. A
   * same-value apply submits nothing at all: the core would accept it and mint a
   * redundant revision, so the no-op is decided here before the command exists.
   * The authority's own refusal (`feature.wrap-on-linear` and friends) is kept
   * by name instead of being flattened into a generic failure.
   */
  setTopology(choice: Topology): TopologyWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        refusal: null,
        message: "Open a DNA document before changing its topology",
      };
    }
    const document = workspace.document(target.documentId);
    if (document.molecule !== "dna") {
      return {
        ok: false,
        code: "not-dna",
        refusal: null,
        message: `Topology changes need a DNA document; ${document.name} is ${document.molecule.toUpperCase()}`,
      };
    }
    if (!isTopologyChange(document.topology, choice)) {
      return { ok: true, changed: false };
    }
    const result = workspace.submitOperation(
      target.documentId,
      `${target.documentId}::tables`,
      setTopologyOperation(choice),
    );
    this.refresh(true);
    if (result.status === "accepted") {
      return { ok: true, changed: true };
    }
    const refusal = topologyRefusal(result.diagnostics);
    return {
      ok: false,
      code: "refused",
      refusal: refusal?.code ?? null,
      message: refusal?.message ?? "The document authority refused the topology change",
    };
  }

  /**
   * Flip the addressed DNA document through exactly one whole-document
   * `reverse-complement` command, so one apply is one revision, one History
   * node (`Reverse complement whole molecule`) and one undo. The core owns the
   * flip: residues, features (mirrored spans with flipped strands),
   * translations and edit markers are remapped by the authority, and an
   * annotation that cannot be mapped faithfully is reported by a named core
   * diagnostic (`editing.feature-dropped`, `editing.feature-clipped`, ...).
   * Nothing here mirrors a coordinate.
   *
   * `no-document` and `not-dna` are refused here, before a command exists. The
   * outcome's `message` is published verbatim as the single status-bar message,
   * on success as well as on failure, and a core refusal keeps its own code in
   * `refusal` instead of being flattened.
   */
  reverseComplement(): ReverseComplementWriteResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return this.publishReverseComplement({
        ok: false,
        code: "no-document",
        refusal: null,
        message: "Open a DNA document before flipping it",
      });
    }
    const document = workspace.document(target.documentId);
    if (document.molecule !== "dna") {
      return this.publishReverseComplement({
        ok: false,
        code: "not-dna",
        refusal: null,
        message: `Flip needs a DNA document; ${document.name} is ${document.molecule.toUpperCase()}`,
      });
    }
    const result = workspace.submitOperation(target.documentId, `${target.documentId}::tables`, {
      kind: "reverse-complement",
      target: { kind: "whole" },
    });
    this.refresh(true);
    if (result.status === "accepted") {
      return this.publishReverseComplement(reverseComplementSuccess(document, result));
    }
    return this.publishReverseComplement(reverseComplementFailure(result));
  }

  /** Publish the flip outcome's message verbatim as the one status-bar message. */
  private publishReverseComplement(
    result: ReverseComplementWriteResult,
  ): ReverseComplementWriteResult {
    this.publish({ ...this.snapshot, message: result.message });
    return result;
  }

  /**
   * Place a library primer in the active document through the one authority.
   *
   * The binding is derived with the same `primer-binding-sites` operation the
   * Add Primer dialog runs, against the document as it stands now. Exactly one
   * exact site is written to `metadata.snapgene.bindingSite` in the established
   * 0-based inclusive `start-end` / `boundStrand` convention, so the Primers
   * table and the canvas agree. Several exact sites are refused by
   * `primer-edit.multiple-exact-sites` rather than guessed, and no site keeps the
   * dialog's `primer-edit.no-exact-site` reason. Nothing mutates the document
   * before the single `add-primer` command is submitted, so one add is one undo
   * and one History node.
   *
   * The v1 library record carries name, sequence and notes only: it keeps no
   * colour and no 5' phosphorylation, so the added primer is uncoloured and
   * unphosphorylated, exactly as the library stores it. `entry.primerId` is kept
   * as the document primer's id, which is what makes the `already-present` check
   * work across repeated adds.
   */
  async insertLibraryPrimer(entry: PrimerLibraryEntry): Promise<PrimerUseResult> {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before using a library primer",
      };
    }
    const document = workspace.document(target.documentId);
    if (document.primers.some((primer) => primer.id === entry.primerId)) {
      return {
        ok: false,
        code: "already-present",
        message: `${entry.name} is already in this document`,
      };
    }
    const derived = await deriveLibraryPrimerSite(
      primerDesignScienceEngine(),
      document,
      entry.sequence,
    );
    if (!derived.ok) {
      return { ok: false, code: derived.code, message: derived.message };
    }
    // The check is asynchronous. If the active document or its residues changed
    // while it ran, the site no longer describes the document being edited and
    // must not be bound.
    const current = this.addressed();
    if (current === null || current.documentId !== target.documentId) {
      return {
        ok: false,
        code: "changed",
        message:
          "The active document changed while the binding site was found; use the primer again",
      };
    }
    if (workspace.document(target.documentId).residues !== document.residues) {
      return {
        ok: false,
        code: "changed",
        message:
          "The document sequence changed while the binding site was found; use the primer again",
      };
    }
    const primer: Primer = buildAddedPrimer(
      {
        name: entry.name,
        sequence: derived.site.primerSequence,
        notes: entry.notes,
        color: null,
        phosphorylated5Prime: false,
        site: derived.site,
        documentResidues: document.residues,
      },
      entry.primerId,
      entry.createdAt,
    );
    const submitted = this.submitPrimerOperation(buildAddPrimerOperation(primer));
    if (!submitted.ok) {
      return { ok: false, code: submitted.code, message: submitted.message };
    }
    return { ok: true, primerId: entry.primerId, binding: derived.site };
  }

  /**
   * Add the designed pair as one atomic `compound` command with two
   * `add-primer` edits. The document session mints both primer ids on the
   * authority's annotation-id path, and the names are planned against the
   * primers already in the document, so a repeated command cannot collide.
   * One undo removes both primers and History records one node.
   */
  addDesignedPrimerPair(pair: PrimerPair): PrimerPairAddResult {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a DNA document before adding designed primers",
      };
    }
    if (target.documentId !== pair.documentId) {
      return {
        ok: false,
        code: "changed",
        message: "The active document changed after the pair was designed; run the command again",
      };
    }
    const document = workspace.document(target.documentId);
    const currentTemplate = document.residues.slice(
      pair.template.documentStart,
      pair.template.documentEnd,
    );
    if (
      currentTemplate !== pair.template.residues ||
      pair.template.documentEnd > document.residues.length
    ) {
      return {
        ok: false,
        code: "changed",
        message: "The document sequence changed after the pair was designed; run the command again",
      };
    }
    const names = planPrimerPairNames(document.primers.map((primer) => primer.name));
    const session = workspace.session(target.documentId);
    const ids = {
      forward: session.nextAnnotationId("primer"),
      reverse: session.nextAnnotationId("primer"),
    };
    const operation = buildPrimerPairOperation({
      pair,
      names,
      ids,
      dateAdded: new Date().toISOString(),
    });
    const result = workspace.submitOperation(
      target.documentId,
      `${target.documentId}::tables`,
      operation,
    );
    this.refresh(true);
    if (result.status !== "accepted") {
      const diagnostic =
        result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
      return {
        ok: false,
        code: "refused",
        message: diagnostic?.message ?? "The document authority refused the primer command",
      };
    }
    return { ok: true, names, ids };
  }

  private submitTableOperation(operation: MutationOperation): boolean {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) return false;
    const result = workspace.submitOperation(
      target.documentId,
      `${target.documentId}::tables`,
      operation,
    );
    this.refresh(true);
    return result.status === "accepted";
  }

  /**
   * Submit one annotation command and keep the authority's own refusal, so the
   * dialog reports `command.feature-not-found` and friends by name instead of a
   * generic failure. Primer and feature commands share this one path.
   */
  private submitAnnotationCommand(
    operation: MutationOperation,
  ):
    | { readonly ok: true; readonly annotationId: string }
    | { readonly ok: false; readonly code: "no-document" | "refused"; readonly message: string } {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before submitting an annotation command",
      };
    }
    const result = workspace.submitOperation(
      target.documentId,
      `${target.documentId}::tables`,
      operation,
    );
    this.refresh(true);
    if (result.status === "accepted") {
      return { ok: true, annotationId: annotationIdOf(operation) };
    }
    const diagnostic =
      result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
    return {
      ok: false,
      code: "refused",
      message: diagnostic?.message ?? "The document authority refused the annotation command",
    };
  }

  /** Submit one primer command and keep the primer-specific wording. */
  private submitPrimerOperation(operation: MutationOperation): PrimerWriteResult {
    const result = this.submitAnnotationCommand(operation);
    if (result.ok) return { ok: true, primerId: result.annotationId };
    if (result.code === "no-document") {
      return {
        ok: false,
        code: "no-document",
        message: "Open a DNA document before submitting a primer command",
      };
    }
    return result;
  }

  /** Submit one feature command and keep the feature-specific wording. */
  private submitFeatureOperation(operation: MutationOperation): FeatureWriteResult {
    const result = this.submitAnnotationCommand(operation);
    if (result.ok) return { ok: true, featureId: result.annotationId };
    if (result.code === "no-document") {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before submitting a feature command",
      };
    }
    return result;
  }

  /** Submit one translation command and keep the translation-specific wording. */
  private submitTranslationOperation(operation: MutationOperation): TranslationWriteResult {
    const result = this.submitAnnotationCommand(operation);
    if (result.ok) return { ok: true, translationId: result.annotationId };
    if (result.code === "no-document") {
      return {
        ok: false,
        code: "no-document",
        message: "Open a document before submitting a translation command",
      };
    }
    return { ok: false, code: "refused", message: result.message };
  }

  private applyViewSelection(
    target: { readonly documentId: string; readonly surfaceId: string },
    selection: AdapterSelection | null,
  ): boolean {
    return this.surfaceRegistry.applyViewSelection(target, selection);
  }

  /**
   * The primer the viewer selected by clicking it, or null.
   *
   * A primer click is not a base selection: the surface keeps the primer as a
   * document-level view choice. Copy reads it here so the oligo, tail and
   * mismatched bases included, is what lands on the clipboard.
   */
  selectedPrimerForActive(): Primer | null {
    const target = this.addressed();
    if (target === null || this.workspace === null) return null;
    try {
      const session = this.workspace.session(target.documentId);
      const id = session.selectedPrimer();
      if (id === null) return null;
      return session.document().primers.find((primer) => primer.id === id) ?? null;
    } catch (error) {
      if (error instanceof WorkspaceError) return null;
      throw error;
    }
  }

  selectionForActive(): SelectionState | null {
    const target = this.addressed();
    if (target === null || this.workspace === null) return null;
    try {
      return this.workspace.selection(target.documentId, target.surfaceId);
    } catch (error) {
      if (error instanceof WorkspaceError) return null;
      throw error;
    }
  }

  private addressed(): { readonly documentId: string; readonly surfaceId: string } | null {
    return this.surfaceRegistry.addressed();
  }

  /** The addressed project document an authority management action targets. */
  private projectHistoryContext():
    | { readonly ok: true; readonly authority: DocumentAuthority; readonly documentId: string }
    | { readonly ok: false; readonly result: HistoryManagementFailure } {
    const target = this.addressed();
    const workspace = this.workspace;
    if (target === null || workspace === null) {
      return {
        ok: false,
        result: historyManagementFailure(
          "no-document",
          null,
          "Open a SlapGene project before managing its History",
        ),
      };
    }
    const runtime = this.runtimes.get(target.documentId);
    if (runtime === undefined) {
      return {
        ok: false,
        result: historyManagementFailure(
          "no-document",
          null,
          "Open a SlapGene project before managing its History",
        ),
      };
    }
    try {
      workspace.session(target.documentId);
    } catch (error) {
      if (!(error instanceof WorkspaceError)) throw error;
      return {
        ok: false,
        result: historyManagementFailure(
          "no-document",
          null,
          "Open a SlapGene project before managing its History",
        ),
      };
    }
    if (runtime.formatId !== "opengene-project") {
      return {
        ok: false,
        result: historyManagementFailure(
          "not-project",
          null,
          "History management is only available for SlapGene projects",
        ),
      };
    }
    return { ok: true, authority: workspace.authorityRef(), documentId: target.documentId };
  }

  /** Publish one accepted management outcome; a refusal changes nothing. */
  private acceptHistoryManagement(
    result: ValidationResult<HistoryGraph | null>,
    fallback: string,
  ): HistoryManagementResult {
    if (!result.ok) {
      const diagnostic =
        result.diagnostics.find((entry) => entry.severity === "error") ?? result.diagnostics[0];
      return historyManagementFailure(
        "refused",
        diagnostic?.code ?? null,
        diagnostic?.message ?? fallback,
      );
    }
    this.refresh(true);
    return { ok: true, history: result.value };
  }

  /** The active document's canonical History, or null for a gel/no tab. */
  private historyFor(documentId: string | null): HistoryGraph | null {
    const workspace = this.workspace;
    if (documentId === null || workspace === null) return null;
    try {
      return workspace.history(documentId);
    } catch {
      return null;
    }
  }

  private bridge(): SlapGeneBridge | null {
    const bridge = window.slapgene;
    return bridge === undefined ? null : bridge;
  }

  private async saveWith(mode: "save" | "save-as"): Promise<void> {
    const active = this.activeDocumentId();
    if (active === null) return;
    await this.saveDocumentById(active, mode);
  }

  /** Save one named document, defaulting to Save As through Main for pathless ones. */
  private async saveDocumentById(
    documentId: string,
    mode: "save" | "save-as",
  ): Promise<{ readonly ok: boolean; readonly message: string | null }> {
    const bridge = this.bridge();
    const context = this.documentContext(documentId);
    if (bridge === null || context === null || this.snapshot.busy) {
      return { ok: false, message: null };
    }
    const { runtime, document, history, fingerprint } = context;
    // Save is unavailable while the document is clean; the shortcut must not
    // turn that into a stale-revision refusal.
    if (
      documentIsClean(
        mode,
        runtime.savedRevision,
        document.revision,
        runtime.savedHistoryFingerprint,
        fingerprint,
        runtime.formatId === "opengene-project",
      )
    ) {
      return { ok: true, message: null };
    }
    const payload = {
      documentId: runtime.token,
      document,
      history,
    };
    this.publish({ ...this.snapshot, busy: true, message: null, saveRefusal: null });
    let outcome: { readonly ok: boolean; readonly message: string | null };
    try {
      const response: DocumentSaveResponse = await saveRequest(mode, bridge, payload);
      if (!response.ok) {
        this.publish({
          ...this.snapshot,
          busy: false,
          message: response.message,
          saveRefusal: describeSaveRefusal(response, document.documentId),
        });
        outcome = { ok: false, message: response.message };
      } else {
        outcome = this.applySaveSuccess(documentId, runtime, context, response);
      }
    } catch (error) {
      const message = errorMessage(error);
      this.publish({ ...this.snapshot, busy: false, message, saveRefusal: null });
      outcome = { ok: false, message };
    }
    this.refresh(true);
    return outcome;
  }

  /** Publish a malformed reconciled save response and keep the state unchanged. */
  private failSaveAdoption(message: string): { readonly ok: false; readonly message: string } {
    this.publish({ ...this.snapshot, busy: false, message, saveRefusal: null });
    return { ok: false, message };
  }

  /** True while the saved context still matches the live open document and runtime. */
  private saveContextStillCurrent(
    documentId: string,
    runtime: DocumentRuntime,
    context: OpenDocumentContext,
  ): boolean {
    const workspace = this.workspace;
    if (workspace === null || !workspace.isOpen(documentId)) return false;
    if (this.runtimes.get(documentId) !== runtime) return false;
    return (
      workspace.document(documentId) === context.document &&
      workspace.history(documentId) === context.history
    );
  }

  /**
   * Replace one authority entry with Main's canonical reconciled state while
   * preserving its selections, siblings, tabs, undo/redo stacks and History
   * management stacks (sanitized alongside the current state).
   */
  private adoptReconciledAuthorityState(
    documentId: string,
    document: MoleculeDocument,
    history: HistoryGraph | null,
  ): { readonly document: MoleculeDocument; readonly history: HistoryGraph | null } | null {
    const workspace = this.workspace;
    if (workspace === null || !workspace.isOpen(documentId)) return null;
    const authority = workspace.authorityRef();
    const checkpoint = reconciledAuthorityCheckpoint(
      authority.toCheckpoint(),
      documentId,
      document,
      history,
    );
    const restored = DocumentAuthority.restoreFromCheckpoint(checkpoint);
    if (!restored.ok) return null;
    const current = (authority as unknown as MutableAuthorityInternals).documents.get(documentId);
    const adopted = (restored.value as unknown as MutableAuthorityInternals).documents.get(
      documentId,
    );
    if (current === undefined || adopted === undefined) return null;
    Object.assign(current, {
      document: adopted.document,
      history: adopted.history,
      undo: adopted.undo,
      redo: adopted.redo,
      managementUndo: adopted.managementUndo,
      managementRedo: adopted.managementRedo,
    });
    return { document: adopted.document, history: adopted.history };
  }

  /** Record one successful save's runtime savepoint and cached fingerprint. */
  private commitSaveSuccess(
    documentId: string,
    runtime: DocumentRuntime,
    response: Extract<DocumentSaveResponse, { readonly ok: true }>,
    cacheGraph: HistoryGraph | null,
    cacheFingerprint: string | null,
  ): void {
    runtime.savedRevision = response.revision;
    runtime.savedHistoryFingerprint = response.savedHistoryFingerprint;
    // A flat format skips hashing its materialized graph. After Save As to a
    // project, drop that incomplete cache so the next dirty check hashes once.
    if (cacheGraph !== null && cacheFingerprint === null) {
      delete runtime.historyFingerprintCache;
    } else {
      runtime.historyFingerprintCache = { graph: cacheGraph, fingerprint: cacheFingerprint };
    }
    // Reason: Save As can change the session's format (for example a
    // GenBank document into a SlapGene project). The dialog capabilities
    // and the document-level policy control must see the new format now.
    runtime.formatId = response.formatId;
    this.clearAutosaveState(documentId);
    this.publish({ ...this.snapshot, busy: false, message: null, saveRefusal: null });
  }

  /** Apply validated reconciled state on success, else keep the ordinary path. */
  private applySaveSuccess(
    documentId: string,
    runtime: DocumentRuntime,
    context: OpenDocumentContext,
    response: Extract<DocumentSaveResponse, { readonly ok: true }>,
  ): { readonly ok: boolean; readonly message: string | null } {
    const reconciled: ReconciledSaveRead = readReconciledSave(
      response,
      context.document.documentId,
    );
    if (reconciled.kind === "invalid") {
      return this.failSaveAdoption(reconciled.message);
    }
    if (
      reconciled.kind === "accepted" &&
      this.saveContextStillCurrent(documentId, runtime, context)
    ) {
      const adopted = this.adoptReconciledAuthorityState(
        documentId,
        reconciled.document,
        reconciled.history,
      );
      if (adopted === null) {
        return this.failSaveAdoption(
          "The saved state returned by Main was invalid; the document remains open",
        );
      }
      this.workspace?.session(documentId).renderAll();
      this.commitSaveSuccess(
        documentId,
        runtime,
        response,
        adopted.history,
        response.savedHistoryFingerprint,
      );
      return { ok: true, message: null };
    }
    this.commitSaveSuccess(documentId, runtime, response, context.history, context.fingerprint);
    return { ok: true, message: null };
  }

  /**
   * Accept one opened document and carry its parser warnings into the existing
   * runtime/status state. The status line also names native History limitations;
   * only the parser's opaque-packet warning or refusal is retained as the
   * document's History marker, because a limitation describes a graph that may
   * legitimately be erased later. Re-focusing an already-open document keeps
   * the marker because the focus response has no diagnostics of its own.
   */
  private acceptOpenedDocument(
    response: Extract<DocumentOpenResponse, { readonly ok: true }>,
    preserveNullHistory = true,
  ): string | null {
    const previousWarning = this.snapshot.documents.find(
      (entry) => entry.documentId === response.document.documentId,
    )?.historyWarning;
    this.lifecycle.acceptOpenedDocument(response, preserveNullHistory);
    const opaqueWarning = historyNotImportedMessage(response.diagnostics);
    const warning = opaqueWarning ?? historyLoadedWithLimitationsMessage(response.diagnostics);
    const retained = opaqueWarning ?? previousWarning ?? null;
    const runtime = this.runtimes.get(response.document.documentId);
    if (runtime !== undefined && retained !== null) runtime.historyWarning = retained;
    return warning;
  }

  /**
   * Publish one caller-provided status line. It replaces the previous message
   * in the same snapshot every store operation publishes to, so a later save,
   * open or authority refusal is never hidden behind an older clipboard note.
   */
  publishStatus(message: string | null): void {
    this.publish({ ...this.snapshot, message });
  }

  /** Clear the accessible native History save refusal without editing state. */
  dismissSaveRefusal(): void {
    if ((this.snapshot.saveRefusal ?? null) === null) return;
    this.publish({ ...this.snapshot, saveRefusal: null });
  }

  /** Reuse the runtime's cached History digest for the same graph object. */
  private historyFingerprintFor(
    runtime: DocumentRuntime,
    history: HistoryGraph | null,
  ): string | null {
    const cached = runtime.historyFingerprintCache;
    if (cached?.graph === history) return cached.fingerprint;
    const fingerprint = historyFingerprint(history);
    runtime.historyFingerprintCache = { graph: history, fingerprint };
    return fingerprint;
  }

  /** The authoritative snapshot inputs for one open document, or null. */
  private documentContext(documentId: string): OpenDocumentContext | null {
    const workspace = this.workspace;
    const runtime = this.runtimes.get(documentId);
    if (workspace === null || runtime === undefined) return null;
    try {
      const document = workspace.document(documentId);
      const history = workspace.history(documentId);
      const fingerprint =
        runtime.formatId === "opengene-project"
          ? this.historyFingerprintFor(runtime, history)
          : null;
      const dirty = !documentIsClean(
        "save",
        runtime.savedRevision,
        document.revision,
        runtime.savedHistoryFingerprint,
        fingerprint,
        runtime.formatId === "opengene-project",
      );
      return { workspace, runtime, document, history, fingerprint, dirty };
    } catch {
      return null;
    }
  }

  private autosaveSignature(document: MoleculeDocument, fingerprint: string | null): string {
    return `${String(document.revision)}:${fingerprint ?? "null"}`;
  }

  private clearAutosaveTimer(documentId: string): void {
    const timer = this.autosaveTimers.get(documentId);
    if (timer !== undefined && typeof window.clearTimeout === "function") {
      window.clearTimeout(timer);
    }
    this.autosaveTimers.delete(documentId);
    this.autosaveScheduled.delete(documentId);
  }

  private clearAutosaveState(documentId: string): void {
    this.clearAutosaveTimer(documentId);
    this.autosaveHandled.delete(documentId);
    this.autosaveInFlight.delete(documentId);
  }

  /**
   * Debounce automatic recovery journals for dirty documents with a saved
   * target. Selection-only and render refreshes revisit the same revision and
   * History fingerprint, so they neither reset the timer nor rewrites.
   */
  private scheduleAutosaves(): void {
    if (typeof window.setTimeout !== "function") return;
    const entries = this.openDocumentsForAutosave();
    if (entries === null) return;
    const openIds = new Set(entries.map((entry) => entry.documentId));
    for (const documentId of [...this.autosaveTimers.keys()]) {
      if (!openIds.has(documentId)) this.clearAutosaveState(documentId);
    }
    for (const entry of entries) {
      this.scheduleAutosaveFor(entry.documentId);
    }
  }

  private openDocumentsForAutosave(): readonly { readonly documentId: string }[] | null {
    const workspace = this.workspace;
    if (workspace === null) return null;
    try {
      return workspace.snapshot().documents;
    } catch {
      return null;
    }
  }

  private scheduleAutosaveFor(documentId: string): void {
    const context = this.autosaveContext(documentId);
    if (context === null) {
      this.clearAutosaveTimer(documentId);
      return;
    }
    const signature = this.autosaveSignature(context.document, context.fingerprint);
    if (this.autosaveHandled.get(documentId) === signature) {
      this.clearAutosaveTimer(documentId);
      return;
    }
    if (
      this.autosaveInFlight.get(documentId) === signature ||
      this.autosaveScheduled.get(documentId) === signature
    ) {
      return;
    }
    this.clearAutosaveTimer(documentId);
    const timer = window.setTimeout(() => {
      this.autosaveTimers.delete(documentId);
      this.autosaveScheduled.delete(documentId);
      void this.runAutosave(documentId, signature);
    }, AUTOSAVE_DEBOUNCE_MS);
    this.autosaveTimers.set(documentId, timer);
    this.autosaveScheduled.set(documentId, signature);
  }

  /** A dirty document with a saved target, or null when autosave must skip it. */
  private autosaveContext(documentId: string): OpenDocumentContext | null {
    const context = this.documentContext(documentId);
    if (context === null || !context.dirty || context.runtime.savedRevision === null) return null;
    return context;
  }

  /** Write one debounced recovery journal without touching savepoint state. */
  private async runAutosave(documentId: string, signature: string): Promise<void> {
    const context = this.autosaveContext(documentId);
    if (context === null) return;
    const currentSignature = this.autosaveSignature(context.document, context.fingerprint);
    if (currentSignature !== signature) {
      this.scheduleAutosaves();
      return;
    }
    const bridge = this.bridge();
    if (bridge === null || this.autosaveInFlight.has(documentId)) return;
    this.autosaveInFlight.set(documentId, signature);
    try {
      const response = await bridge.autosaveDocument({
        documentId: context.runtime.token,
        document: context.document,
        history: context.history,
      });
      this.applyAutosaveOutcome(context, documentId, signature, response);
    } catch (error) {
      this.recordAutosaveError(context, documentId, signature, error);
    } finally {
      this.finishAutosave(context, documentId, signature);
    }
  }

  private applyAutosaveOutcome(
    context: OpenDocumentContext,
    documentId: string,
    signature: string,
    response: DocumentAutosaveResponse,
  ): void {
    if (this.runtimes.get(documentId) !== context.runtime) return;
    this.autosaveHandled.set(documentId, signature);
    if (!response.ok) {
      this.publish({ ...this.snapshot, message: response.message });
    }
  }

  private recordAutosaveError(
    context: OpenDocumentContext,
    documentId: string,
    signature: string,
    error: unknown,
  ): void {
    if (this.runtimes.get(documentId) !== context.runtime) return;
    this.autosaveHandled.set(documentId, signature);
    this.publish({ ...this.snapshot, message: errorMessage(error) });
  }

  private finishAutosave(
    context: OpenDocumentContext,
    documentId: string,
    signature: string,
  ): void {
    if (this.autosaveInFlight.get(documentId) === signature) {
      this.autosaveInFlight.delete(documentId);
    }
    if (this.runtimes.get(documentId) === context.runtime) this.scheduleAutosaves();
  }

  /** Re-read the authoritative workspace state and publish only on change. */
  refresh(force = false): void {
    // A commit listener is called synchronously from inside a session write, so
    // the selection fan-out below can commit while this refresh is running. The
    // reads this call makes after the fan-out already see that write, so the
    // nested pass has nothing left to publish; re-entering would let the
    // fan-out adopt its own echo as a fresh change and overwrite the recorded
    // selection. Drop the nested pass.
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      this.refreshFromWorkspace(force);
    } finally {
      this.refreshing = false;
    }
  }

  private refreshFromWorkspace(force: boolean): void {
    const workspace = this.workspace;
    if (workspace === null) {
      this.publishEmptyWorkspace(force);
      return;
    }

    // The sync runs before the snapshot so the published selection reflects the
    // writes it just made, and it runs even when the snapshot is unchanged: it
    // is a write side effect, not a snapshot input.
    this.selectionFanout.syncDocumentSelections(workspace);

    let shell: {
      readonly documents: DocumentSummary[];
      readonly activeDocumentId: string | null;
      readonly selection: SelectionSummary;
    };
    try {
      const snapshot = workspace.snapshot();
      shell = {
        documents: this.documentSummaries(workspace),
        activeDocumentId: snapshot.activeDocumentId,
        selection: this.activeSelection(workspace, snapshot.activeDocumentId),
      };
    } catch (error) {
      if (!(error instanceof WorkspaceError)) throw error;
      shell = { documents: [], activeDocumentId: null, selection: EMPTY_SELECTION };
    }

    const next: DocumentShellSnapshot = {
      ...this.snapshot,
      status: "idle",
      documents: shell.documents,
      activeDocumentId: shell.activeDocumentId,
      selection: { spans: shell.selection.spans, caret: shell.selection.caret },
    };
    if (force || !sameSnapshot(this.snapshot, next)) {
      this.publish(next);
    }
    this.scheduleAutosaves();
  }

  /** Publish the empty shell when a rebuild left no workspace behind. */
  private publishEmptyWorkspace(force: boolean): void {
    if (!force && this.snapshot.documents.length === 0 && this.snapshot.activeDocumentId === null) {
      return;
    }
    this.publish({
      ...this.snapshot,
      documents: [],
      activeDocumentId: null,
      selection: EMPTY_SELECTION,
    });
  }

  /** The summary row of every open document, in tab order. */
  private documentSummaries(workspace: DocumentWorkspace): DocumentSummary[] {
    return workspace
      .snapshot()
      .documents.map((entry) => documentSummary(workspace, entry, this.runtimes));
  }

  /** The addressed document's selection on its addressed surface, or empty. */
  private activeSelection(
    workspace: DocumentWorkspace,
    activeDocumentId: string | null,
  ): SelectionSummary {
    if (activeDocumentId === null) return EMPTY_SELECTION;
    const surfaceId = this.resolveSurface(activeDocumentId, this.snapshot.activePanel);
    if (
      !workspace.isOpen(activeDocumentId) ||
      !workspace.surfaceIds(activeDocumentId).includes(surfaceId)
    ) {
      return EMPTY_SELECTION;
    }
    return workspace.selection(activeDocumentId, surfaceId);
  }

  private publish(next: DocumentShellSnapshot): void {
    // The lifecycle owns the generation counter and the inspection record, so
    // every publish stamps both. Generation changes only when a rebuild installs
    // a new authority; the shell remounts on that change.
    const withGeneration = {
      ...next,
      generation: this.lifecycle.generation,
      inspection: this.lifecycle.currentInspection,
    };
    this.snapshot = withGeneration;
    for (const listener of this.listeners) listener();
  }
}

// Slice 0 moved the pure snapshot and selection helpers into their own modules.
// They are re-exported here so every existing import path keeps working.
export type {
  DocumentRuntime,
  DocumentSeed,
  DocumentShellSnapshot,
  DocumentSummary,
  ReverseComplementWriteResult,
};
export {
  annotationIdOf,
  documentIsClean,
  documentSummary,
  reverseComplementFailure,
  reverseComplementSuccess,
  sameSnapshot,
  saveRequest,
};
export type { DocumentSelectionValue, SelectionSummary };
export {
  adapterSelectionFrom,
  hasSelectionValue,
  rangeSpansOf,
  sameSelectionValue,
  selectionKind,
  selectionValue,
};
