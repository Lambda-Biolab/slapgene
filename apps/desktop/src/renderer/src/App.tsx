import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type JSX,
} from "react";
import { Splitter, tokenValue } from "@slapgene/ui";
import { selectionReadout } from "@slapgene/ove-adapter";
import type { MoleculeDocument, Span } from "@slapgene/core";
import { isRangeSpan } from "@slapgene/core";
import { DocumentTabs } from "./components/DocumentTabs";
import { GelView } from "./components/GelView";
import { InfoPanel } from "./components/InfoPanel";
import { MenuBar } from "./components/MenuBar";
import { MultifileMap } from "./components/MultifileMap";
import { ProjectRail } from "./components/ProjectRail";
import { SaveRefusalNotice } from "./components/SaveRefusalNotice";
import { StatusBar } from "./components/StatusBar";
import { ToolStrip } from "./components/ToolStrip";
import { Toolbar } from "./components/Toolbar";
import { WorkspacePane } from "./components/WorkspacePane";
import { InsertBasesDialog } from "./components/InsertBasesDialog";
import { cloningDialogOpen } from "./dialogs/dialogs-open";
import { WindowCloseDialog } from "./components/WindowCloseDialog";
import { DialogRegistry } from "./dialogs/registry";
import type { EnzymeSetImportOutcome } from "./components/EnzymeSetsDialog";
import { useEnzymeSiteHighlights } from "./enzyme-site-highlight";
import {
  DocumentStore,
  type DocumentShellSnapshot,
  type DocumentSummary,
  type WindowCloseBulkOutcome,
} from "./document-store";
import { documentMoleculeFlags, resolveFeatureTarget, resolvePrimerTarget } from "./document-reads";
import {
  activeTabId,
  gelCloseAllRefusal,
  gelTabDirty,
  gelTabEntries,
  gelWorkspace,
  type GelTab,
} from "./gel-tab-model";
import { platformForShell } from "./shortcut-bindings";
import type {
  CollectionEntry,
  CreateGelDocumentPayload,
  RecentEntry,
  ThemePreference,
} from "../../shared/ipc";
import { menusForShell } from "./menu/menus";
import { useNativeMacMenu } from "./use-native-menu";
import { chooseAppearance } from "./appearance-choice";
import { browserThemeRoot } from "./theme-browser";
import { MIN_PANE_RATIO, MAX_PANE_RATIO } from "./layout";
import { useShellInfo } from "./use-shell-info";
import { useShellChrome } from "./use-shell-chrome";
import { useShellShortcuts } from "./use-shell-shortcuts";
import { useDialogState } from "./use-dialog-state";
import { useEntitySelection } from "./use-entity-selection";
import { useGelTabs } from "./use-gel-tabs";
import { useEnzymeSession } from "./use-enzyme-session";
import { useWorkspaceLayout } from "./use-workspace-layout";
import { useDocumentCommands } from "./use-document-commands";
import { useFindBar } from "./use-find-bar";
import { useSurfaceRegistry } from "./use-surface-registry";
import { useSurfaceCommands } from "./use-surface-commands";
import { useDialogEntries } from "./use-dialog-entries";
import { useLibrary } from "./use-library";
import { useMenuActions } from "./use-menu-actions";
import { usePreferences } from "./use-preferences";
import { useLicenceInventory } from "./use-licence-inventory";
import type { EntityRef } from "./tables";

function pixelToken(name: string): number {
  const parsed = Number.parseInt(tokenValue(name).replace("px", ""), 10);
  if (!Number.isFinite(parsed)) throw new Error(`Non-pixel layout token: ${name}`);
  return parsed;
}

const RAIL_DEFAULT_WIDTH = pixelToken("--og-rail-width");
const RAIL_MIN_WIDTH = pixelToken("--og-rail-min-width");
const RAIL_MAX_WIDTH = pixelToken("--og-rail-max-width");
const INFO_DEFAULT_WIDTH = pixelToken("--og-info-width");
const INFO_MIN_WIDTH = pixelToken("--og-info-min-width");
const INFO_MAX_WIDTH = pixelToken("--og-info-max-width");

/** An open dialog makes the workspace behind it inert. */
/** The orientation the viewer toolbar starts from for a document. */
function activeViewerTopology(
  document: { readonly topology: "linear" | "circular" } | null,
): "linear" | "circular" {
  return document?.topology === "linear" ? "linear" : "circular";
}

function inertWhenOpen(dialogOpen: boolean): { readonly inert?: string } {
  return dialogOpen ? { inert: "" } : {};
}

function hasUnsavedDocuments(
  documents: readonly DocumentSummary[],
  gelTabs: readonly GelTab[],
): boolean {
  return documents.some((document) => document.dirty) || gelTabs.some((tab) => gelTabDirty(tab));
}

function SaveRefusalLayer({
  snapshot,
  activeDocument,
  onDismiss,
}: {
  readonly snapshot: DocumentShellSnapshot;
  readonly activeDocument: DocumentSummary | null;
  readonly onDismiss: () => void;
}): JSX.Element | null {
  const refusal = snapshot.saveRefusal ?? null;
  if (refusal === null || refusal.documentId !== activeDocument?.documentId) return null;
  return <SaveRefusalNotice explanation={refusal} onDismiss={onDismiss} />;
}

/** Enzyme-set feedback wins over the store's own status message while shown. */
function statusMessage(enzymeSetMessage: string | null, message: string | null): string | null {
  return enzymeSetMessage ?? message;
}

function workspaceClassName(railOpen: boolean): string {
  return railOpen ? "workspace" : "workspace workspace--rail-closed";
}

function shellClassName(nativeMenu: boolean): string {
  return nativeMenu ? "shell shell--native-menu" : "shell";
}

interface ProjectRailAreaProps {
  readonly open: boolean;
  readonly documents: readonly DocumentSummary[];
  readonly collection: readonly CollectionEntry[];
  readonly recent: readonly RecentEntry[];
  readonly busy: boolean;
  readonly hasActiveDocument: boolean;
  readonly railWidth: number;
  readonly onOpen: () => void;
  readonly onAddCurrent: () => void;
  readonly onOpenCollection: (collectionId: string) => void;
  readonly onRemoveCollection: (collectionId: string) => void;
  readonly onOpenRecent: (recentId: string) => void;
  readonly onResize: (width: number) => void;
}

/** One Main close request waiting for the user's whole-window decision. */
interface WindowClosePrompt {
  readonly requestId: string;
  readonly dirtyCount: number;
  readonly busy: boolean;
  readonly error: string | null;
  readonly recoveryAvailable: boolean;
  readonly recoveryUnavailableReason: string | null;
}

interface WindowCloseController {
  readonly prompt: WindowClosePrompt | null;
  readonly saveAll: () => void;
  readonly dontSave: () => void;
  readonly recovery: () => void;
  readonly cancel: () => void;
}

function anyDialogOpenFor(
  dialogOpen: boolean,
  pasteDialogOpen: boolean,
  windowCloseOpen: boolean,
): boolean {
  return dialogOpen || pasteDialogOpen || windowCloseOpen;
}

/** Keep any modal above the workspace inert while the window-close prompt is up. */
function WindowCloseHost({
  prompt,
  onSaveAll,
  onDontSave,
  onCloseWithRecovery,
  onCancel,
}: {
  readonly prompt: WindowClosePrompt | null;
  readonly onSaveAll: () => void;
  readonly onDontSave: () => void;
  readonly onCloseWithRecovery: () => void;
  readonly onCancel: () => void;
}): JSX.Element | null {
  if (prompt === null) return null;
  return (
    <WindowCloseDialog
      dirtyCount={prompt.dirtyCount}
      busy={prompt.busy}
      error={prompt.error}
      recoveryAvailable={prompt.recoveryAvailable}
      recoveryUnavailableReason={prompt.recoveryUnavailableReason}
      onSaveAll={onSaveAll}
      onDontSave={onDontSave}
      onCloseWithRecovery={onCloseWithRecovery}
      onCancel={onCancel}
    />
  );
}

/** Whether the whole-window prompt can offer recovery journals, and why not. */
function windowRecoveryAvailability(
  store: DocumentStore,
  dirtyGelCount: number,
): { readonly available: boolean; readonly unavailableReason: string | null } {
  if (dirtyGelCount > 0) {
    return {
      available: false,
      unavailableReason:
        "Close with Recovery is unavailable because a dirty gel document cannot have a recovery journal. Save it first or close without saving.",
    };
  }
  if (!store.canCloseDirtyDocumentsWithRecovery()) {
    return {
      available: false,
      unavailableReason:
        "Close with Recovery is unavailable because a dirty document has no saved file location yet. Save it first or close without saving.",
    };
  }
  return { available: true, unavailableReason: null };
}

/** Run one durable whole-window action other than the explicit Don't Save. */
async function runWindowCloseAction(
  kind: "save-all" | "recovery",
  store: DocumentStore,
  saveDirtyGels: () => Promise<WindowCloseBulkOutcome>,
  gelTabs: readonly GelTab[],
): Promise<WindowCloseBulkOutcome> {
  if (kind === "save-all") {
    const saved = await store.saveAllForWindowClose();
    return saved.ok ? await saveDirtyGels() : saved;
  }
  if (gelTabs.some((tab) => gelTabDirty(tab))) {
    return {
      ok: false,
      message:
        "A dirty gel document cannot be closed with a recovery journal; save it first. The window remains open.",
    };
  }
  return store.closeWithRecoveryForWindow();
}

/**
 * The renderer half of Main's whole-window close handshake. Clean windows allow
 * immediately; dirty windows show one prompt whose Save All or Close with
 * Recovery action confirms only after every document is durably handled.
 */
function useWindowCloseController(
  store: DocumentStore,
  gelTabs: readonly GelTab[],
): WindowCloseController {
  const [windowClose, setWindowClose] = useState<WindowClosePrompt | null>(null);
  const windowCloseRef = useRef<WindowClosePrompt | null>(null);
  const windowCloseActiveRef = useRef<string | null>(null);
  const gelTabsRef = useRef(gelTabs);
  windowCloseRef.current = windowClose;
  gelTabsRef.current = gelTabs;

  const updateWindowClose = useCallback((next: WindowClosePrompt | null): void => {
    windowCloseRef.current = next;
    setWindowClose(next);
  }, []);

  const confirmWindowClose = useCallback(
    async (
      requestId: string,
      decision: "allow" | "cancel",
    ): Promise<{ readonly ok: boolean; readonly message: string | null }> => {
      const bridge = window.slapgene;
      if (bridge === undefined) {
        return {
          ok: false,
          message: "The desktop bridge is unavailable; the window remains open.",
        };
      }
      try {
        const response = await bridge.confirmWindowClose({ requestId, decision });
        return response.ok ? { ok: true, message: null } : { ok: false, message: response.message };
      } catch {
        return {
          ok: false,
          message: "The window close could not be confirmed; the window remains open.",
        };
      }
    },
    [],
  );

  const saveDirtyGels = useCallback(async (): Promise<WindowCloseBulkOutcome> => {
    const dirtyGels = gelTabsRef.current.filter((tab) => gelTabDirty(tab));
    for (const tab of dirtyGels) {
      const response = await store.saveGelDocument(
        { documentId: tab.token, document: tab.document },
        "save",
      );
      if (response === null || !response.ok) {
        return {
          ok: false,
          message:
            response?.message ?? "A gel document could not be saved; the window remains open.",
        };
      }
    }
    return { ok: true };
  }, [store]);

  const resolveWindowCloseAction = useCallback(
    async (
      request: WindowClosePrompt,
      kind: "save-all" | "dont-save" | "recovery",
    ): Promise<void> => {
      if (request.busy) return;
      const pending: WindowClosePrompt = { ...request, busy: true, error: null };
      updateWindowClose(pending);
      const outcome: WindowCloseBulkOutcome =
        kind === "dont-save"
          ? { ok: true }
          : await runWindowCloseAction(kind, store, saveDirtyGels, gelTabsRef.current);
      if (windowCloseActiveRef.current !== request.requestId) return;
      if (!outcome.ok) {
        updateWindowClose({ ...pending, busy: false, error: outcome.message });
        return;
      }
      const confirmed = await confirmWindowClose(request.requestId, "allow");
      if (windowCloseActiveRef.current !== request.requestId) return;
      if (!confirmed.ok) {
        updateWindowClose({
          ...pending,
          busy: false,
          error: confirmed.message ?? "The window could not be closed; it remains open.",
        });
        return;
      }
      store.clearAutosaveForWindowClose();
      windowCloseActiveRef.current = null;
      updateWindowClose(null);
    },
    [confirmWindowClose, saveDirtyGels, store, updateWindowClose],
  );

  const cancelWindowClose = useCallback(async (): Promise<void> => {
    const current = windowCloseRef.current;
    if (current === null || current.busy) return;
    updateWindowClose({ ...current, busy: true, error: null });
    const confirmed = await confirmWindowClose(current.requestId, "cancel");
    if (windowCloseActiveRef.current !== current.requestId) return;
    if (!confirmed.ok) store.publishStatus(confirmed.message);
    windowCloseActiveRef.current = null;
    updateWindowClose(null);
  }, [confirmWindowClose, store, updateWindowClose]);

  useEffect(() => {
    const bridge = window.slapgene;
    if (bridge === undefined) return;
    return bridge.onWindowCloseRequested((request) => {
      if (typeof request.requestId !== "string" || request.requestId.length === 0) return;
      if (windowCloseActiveRef.current !== null) return;
      const requestId = request.requestId;
      windowCloseActiveRef.current = requestId;
      const dirtyGelCount = gelTabsRef.current.filter((tab) => gelTabDirty(tab)).length;
      const dirtyCount = store.dirtyDocumentCount() + dirtyGelCount;
      if (dirtyCount === 0) {
        void confirmWindowClose(requestId, "allow").then((result) => {
          if (result.ok) {
            store.clearAutosaveForWindowClose();
            return;
          }
          if (windowCloseActiveRef.current === requestId) windowCloseActiveRef.current = null;
        });
        return;
      }
      const recovery = windowRecoveryAvailability(store, dirtyGelCount);
      updateWindowClose({
        requestId,
        dirtyCount,
        busy: false,
        error: null,
        recoveryAvailable: recovery.available,
        recoveryUnavailableReason: recovery.unavailableReason,
      });
    });
  }, [confirmWindowClose, store, updateWindowClose]);

  const saveAll = useCallback((): void => {
    const current = windowCloseRef.current;
    if (current !== null) void resolveWindowCloseAction(current, "save-all");
  }, [resolveWindowCloseAction]);
  const dontSave = useCallback((): void => {
    const current = windowCloseRef.current;
    if (current !== null) void resolveWindowCloseAction(current, "dont-save");
  }, [resolveWindowCloseAction]);
  const recovery = useCallback((): void => {
    const current = windowCloseRef.current;
    if (current !== null) void resolveWindowCloseAction(current, "recovery");
  }, [resolveWindowCloseAction]);
  const cancel = useCallback((): void => {
    void cancelWindowClose();
  }, [cancelWindowClose]);

  return { prompt: windowClose, saveAll, dontSave, recovery, cancel };
}

/** The resizable project rail keeps its width state while collapsed. */
function ProjectRailArea({
  open,
  documents,
  collection,
  recent,
  busy,
  hasActiveDocument,
  railWidth,
  onOpen,
  onAddCurrent,
  onOpenCollection,
  onRemoveCollection,
  onOpenRecent,
  onResize,
}: ProjectRailAreaProps): JSX.Element | null {
  if (!open) return null;
  return (
    <>
      <ProjectRail
        documents={documents}
        collection={collection}
        recent={recent}
        busy={busy}
        hasActiveDocument={hasActiveDocument}
        onOpen={onOpen}
        onAddCurrent={onAddCurrent}
        onOpenCollection={onOpenCollection}
        onRemoveCollection={onRemoveCollection}
        onOpenRecent={onOpenRecent}
      />
      <Splitter
        label="Resize project rail"
        value={railWidth}
        min={RAIL_MIN_WIDTH}
        max={RAIL_MAX_WIDTH}
        onResize={onResize}
      />
    </>
  );
}

export function App(): JSX.Element {
  const storeRef = useRef<DocumentStore | null>(null);
  if (storeRef.current === null) storeRef.current = new DocumentStore();
  const store = storeRef.current;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const [railWidth, setRailWidth] = useState(RAIL_DEFAULT_WIDTH);
  const [infoWidth, setInfoWidth] = useState(INFO_DEFAULT_WIDTH);
  const [menuOpen, setMenuOpen] = useState(false);

  const workspaceRef = useRef<HTMLDivElement>(null);
  const documentBodyRef = useRef<HTMLDivElement>(null);
  const panesRef = useRef<HTMLDivElement>(null);
  const restoreInfoToggleFocusRef = useRef(false);

  const shellInfo = useShellInfo();
  const {
    state: shellState,
    toggleInfo: toggleInfoPanel,
    toggleRail: toggleRailPanel,
    applyInfoOpen,
    applyActiveView,
  } = useShellChrome();
  const {
    collection,
    recent,
    refreshLibrary,
    openGelLaneSource,
    chooseGelCreateFiles,
    openRecentSource,
    openDroppedSource,
  } = useLibrary(store);
  const { settings, settingsError, savePreferences } = usePreferences({
    settingsService: store.settingsService,
    applyInfoOpen,
  });
  const gel = useGelTabs(store);
  const {
    create: createGel,
    select: selectGel,
    save: saveActiveGel,
    saveDirty: saveDirtyGelsHook,
    closeActive: closeActiveGel,
    closeAll: closeAllGels,
  } = gel;
  const onClearGel = useCallback((): void => {
    selectGel(null);
  }, [selectGel]);

  const windowClose = useWindowCloseController(store, gel.tabs);
  const platform = platformForShell(shellInfo);
  const workspace = store.currentWorkspace();
  const { activeGelTab, gelActive, activeDocument } = gelWorkspace(
    gel.tabs,
    gel.activeId,
    snapshot.documents,
    snapshot.activeDocumentId,
  );

  const activeDocumentModel = useMemo(() => {
    if (gelActive || workspace === null || activeDocument === null) return null;
    try {
      return workspace.document(activeDocument.documentId);
    } catch {
      return null;
    }
  }, [gelActive, workspace, activeDocument]);

  const selectionStatus = useMemo(() => {
    if (activeDocumentModel === null || snapshot.selection.spans.length === 0) return null;
    const readout = selectionReadout(activeDocumentModel, {
      spans: snapshot.selection.spans,
      caret: null,
    });
    return `Selected: ${readout.label}`;
  }, [activeDocumentModel, snapshot.selection]);

  const activeHistory = useMemo(() => {
    if (gelActive || workspace === null || activeDocument === null) return null;
    try {
      return workspace.history(activeDocument.documentId);
    } catch {
      return null;
    }
  }, [gelActive, workspace, activeDocument]);

  const entity = useEntitySelection({
    store,
    document: activeDocumentModel,
    history: activeHistory,
    activeDocumentId: snapshot.activeDocumentId,
  });
  const {
    selectedEntity,
    selectedPrimer,
    selectedFeature,
    selectedTranslation,
    primerRemoveId,
    featureRemoveId,
    setSelected: setSelectedEntity,
    setTranslationId: setSelectedTranslationId,
    setPrimerRemoveId,
    setFeatureRemoveId,
    select: selectEntity,
    inspect: inspectEntity,
    requestRemoveFeature,
    requestRemovePrimer,
    updateFeature,
    updatePrimer,
  } = entity;

  // The dialog flags live in the hook; the removal ids above stay with the entity
  // state and the hook receives their booleans and close paths.
  const dismissPrimerRemoval = (): void => {
    setPrimerRemoveId(null);
  };
  const dismissFeatureRemoval = (): void => {
    setFeatureRemoveId(null);
  };
  const dialogs = useDialogState({
    inspection: snapshot.inspection,
    dismissInspection: () => {
      store.dismissInspection();
    },
    closeRequest: store.pendingClose(),
    dismissCloseRequest: () => {
      store.cancelPendingClose();
    },
    primerRemoval: entity.primerRemoval,
    featureRemoval: entity.featureRemoval,
    dismissPrimerRemoval,
    dismissFeatureRemoval,
  });
  const {
    open,
    close,
    exportTarget,
    dialogOpen,
    setters,
    setAnnotationRefusal,
    setRecoveryEntries,
  } = dialogs;

  // Startup recovery lists journals once; an empty result never opens a dialog.
  useEffect(() => {
    let cancelled = false;
    void store.listRecoveryEntries().then((response) => {
      if (cancelled || response === null || !response.ok || response.entries.length === 0) return;
      setRecoveryEntries(response.entries);
    });
    return () => {
      cancelled = true;
    };
  }, [setRecoveryEntries, store]);

  // OS-open requests wait in Main until this listener is installed, so a file
  // opened before React mounted is drained here instead of lost.
  useEffect(() => {
    const bridge = window.slapgene;
    if (bridge === undefined) return;
    let active = true;
    let unsubscribe: () => void = () => undefined;
    try {
      unsubscribe = bridge.onOsOpenRequested((request) => {
        if (!active) return;
        if (typeof request.requestId !== "string" || request.requestId.length === 0) return;
        void store.openOsFile(request.requestId);
      });
      // Report readiness only after the listener is installed.
      void bridge.reportOsOpenReady().catch(() => undefined);
    } catch {
      // A bridge without OS-open support leaves the shell usable.
    }
    return () => {
      active = false;
      unsubscribe();
    };
  }, [store]);
  const licenceInventory = useLicenceInventory(open.aboutTab !== null);
  const {
    setGoldenGateSettingsOpen,
    setGelOpen,
    setInsertLigationMode,
    setPrimerEditor,
    setPrimerSelectionOpen,
  } = setters;

  /**
   * The create path closes the dialog only on success. The callback is stable
   * because `gel.create` and the dialog setter are stable, so the registry sees
   * one identity for the whole lifetime of the shell.
   */
  const createGelDocument = useCallback(
    async (payload: CreateGelDocumentPayload): Promise<string | null> => {
      const error = await createGel(payload);
      if (error === null) setGelOpen(false);
      return error;
    },
    [createGel, setGelOpen],
  );
  const {
    names: enzymeNames,
    setName: setEnzymeNames,
    hidden: hiddenEnzymes,
    setHidden: setHiddenEnzymes,
    visible: visibleEnzymeNames,
    toggleVisibility: toggleEnzymeVisibility,
    message: enzymeSetMessage,
    setMessage: setEnzymeSetMessage,
    setItems: enzymeSetItems,
    activeSetName: enzymeSetName,
  } = useEnzymeSession(settings.enzymeSets.userSets);
  const { registerSurface } = useSurfaceRegistry(store, visibleEnzymeNames);
  const enzymeSites = useEnzymeSiteHighlights();

  const workspaceLayout = useWorkspaceLayout({
    store,
    snapshot,
    onClearGel,
    onActiveView: applyActiveView,
  });
  const {
    layout,
    mounts,
    applyPaneContext,
    changeView,
    split: splitCurrent,
    closePane: closePaneAction,
    moveDocument: moveDocumentAction,
    multifile: multifileAction,
    toggleSplit,
    activateDocument,
    activateMultifile: activateMultifileDocument,
    setHistoryMode,
    setRatio,
  } = workspaceLayout;

  const removeTarget = resolvePrimerTarget(activeDocumentModel, primerRemoveId);
  const removeFeatureTarget = resolveFeatureTarget(activeDocumentModel, featureRemoveId);

  const { dna: dnaDocumentOpen, protein: proteinDocumentOpen } =
    documentMoleculeFlags(activeDocumentModel);

  // Reference choices for the trace tool are exactly the documents already
  // open in this workspace; nothing is read from disk for the comparison.
  const traceDocuments = useMemo(() => {
    if (workspace === null) return [];
    const documents: MoleculeDocument[] = [];
    for (const descriptor of snapshot.documents) {
      try {
        documents.push(workspace.document(descriptor.documentId));
      } catch {
        // A document can close between the snapshot and this read.
      }
    }
    return documents;
  }, [snapshot.documents, workspace]);

  const refuseForGel = useCallback(
    (command: string): void => {
      if (activeGelTab === null) return;
      setAnnotationRefusal({
        title: `${command} is not available for a gel document`,
        message:
          `The active tab is the agarose gel "${activeGelTab.document.name}". ` +
          `Molecule commands such as ${command} act on a DNA document; ` +
          "open a molecule tab first. The gel's lanes snapshot their source sequences and are " +
          "edited only through the gel panel.",
      });
    },
    [activeGelTab, setAnnotationRefusal],
  );

  const exportEnzymeSet = useCallback(
    async (fileName: string, text: string): Promise<string | null> => {
      const response = await store.enzymeSetService.exportEnzymeSets({ fileName, text });
      if (response === null) return "The export channel did not respond";
      if (!response.ok) return `${response.code}: ${response.message}`;
      return null;
    },
    [store],
  );

  const importEnzymeSets = useCallback(async (): Promise<EnzymeSetImportOutcome | null> => {
    const response = await store.enzymeSetService.importEnzymeSets();
    if (response === null) return { error: "The import channel did not respond" };
    if (!response.ok) {
      return response.code === "cancelled"
        ? null
        : { error: `${response.code}: ${response.message}` };
    }
    return { fileName: response.fileName, text: response.data };
  }, [store]);

  const editEntity = useCallback(
    (ref: EntityRef): void => {
      setSelectedEntity(ref);
      applyInfoOpen(true);
    },
    [applyInfoOpen, setSelectedEntity],
  );

  /**
   * Add Primer opens immediately and, when a range span exists, opens with the
   * strand prompt over the form. A single range leaves the strand ambiguous (the
   * primer may read the top or the bottom strand), so the prompt asks; Cancel
   * leaves the Add Primer form open and empty, and a several-range selection is
   * refused by name in the same prompt.
   */
  const beginAddPrimer = useCallback(
    (spans: readonly Span[]): void => {
      setPrimerSelectionOpen(spans.some(isRangeSpan));
      setPrimerEditor("add");
    },
    [setPrimerEditor, setPrimerSelectionOpen],
  );

  // The overview's distance sort measures from the first selected base, or the
  // caret when the selection is empty; core positions are 0-based.
  const selectionStart = useMemo(() => {
    const span = snapshot.selection.spans[0];
    if (span !== undefined) return span.start + 1;
    return snapshot.selection.caret === null ? null : snapshot.selection.caret + 1;
  }, [snapshot.selection.caret, snapshot.selection.spans]);

  const { surfaceCommands, editAnnotationFromSurface } = useSurfaceCommands({
    store,
    setters,
    setAnnotationRefusal,
    setSelectedEntity,
    beginAddPrimer,
    requestRemoveFeature,
    requestRemovePrimer,
  });

  const hasUnsavedChanges = hasUnsavedDocuments(snapshot.documents, gel.tabs);
  const menus = useMemo(
    () =>
      menusForShell({
        activeDocument,
        activeGelTab,
        gelActive,
        busy: snapshot.busy,
        hasUnsavedChanges,
        hasSelection: snapshot.selection.spans.length > 0,
        hasPrimerSelection: store.selectedPrimerForActive() !== null,
        split: layout.panes.length > 1,
        dnaDocumentOpen,
        proteinDocumentOpen,
        primerSelected: selectedPrimer !== null,
        featureSelected: selectedFeature !== null,
        translationSelected: selectedTranslation !== null,
        enzymeSiteSelected: enzymeSites.selectedIds.length > 0,
        enzymeSiteHighlighted: enzymeSites.highlighted.length > 0,
        enzymeHidden: hiddenEnzymes.length > 0,
        enzymeSelection: enzymeNames.length > 0,
        enzymeSets: enzymeSetItems,
        appearance: settings.display.appearance,
      }),
    [
      activeDocument,
      activeGelTab,
      gelActive,
      hasUnsavedChanges,
      dnaDocumentOpen,
      proteinDocumentOpen,
      layout.panes.length,
      selectedPrimer,
      selectedFeature,
      selectedTranslation,
      enzymeSites,
      hiddenEnzymes,
      enzymeSetItems,
      enzymeNames.length,
      snapshot,
      settings.display.appearance,
      store,
    ],
  );

  const {
    searchSource,
    copySelection,
    cutSelection,
    pasteFromClipboard,
    pasteReverseComplement,
    insertBases,
    confirmInsertBases,
    cancelInsertBases,
    executeShortcut,
  } = useDocumentCommands({
    store,
    workspace,
    activeDocumentModel,
  });
  // The paste dialog is command-owned rather than a menu dialog, but it is a
  // modal for the same reasons: the workspace must be inert behind it and the
  // shell shortcuts must not run through it.
  const pasteDialogOpen = insertBases !== null;
  const anyDialogOpen = anyDialogOpenFor(dialogOpen, pasteDialogOpen, windowClose.prompt !== null);

  const find = useFindBar({
    documents: snapshot.documents,
    activeDocumentId: snapshot.activeDocumentId,
    source: searchSource,
    store,
    setSelectedEntity,
  });

  // Chrome layout state only. Writing a custom property through CSSOM keeps the
  // strict `style-src 'self'` policy intact; no inline style attribute is used.
  useEffect(() => {
    workspaceRef.current?.style.setProperty("--og-rail-width", `${railWidth}px`);
  }, [railWidth]);

  useEffect(() => {
    documentBodyRef.current?.style.setProperty("--og-info-width", `${infoWidth}px`);
  }, [infoWidth]);

  // Closing the Info panel from its own header unmounts the focused button;
  // return focus to the toolbar toggle instead of dropping it on the body.
  useEffect(() => {
    if (shellState.infoOpen || !restoreInfoToggleFocusRef.current) return;
    restoreInfoToggleFocusRef.current = false;
    document.querySelector<HTMLButtonElement>('.toolbar button[aria-label="Info"]')?.focus();
  }, [shellState.infoOpen]);

  const closeInfoPanel = useCallback((): void => {
    restoreInfoToggleFocusRef.current = true;
    toggleInfoPanel();
  }, [toggleInfoPanel]);

  useEffect(() => {
    panesRef.current?.style.setProperty("--pane-ratio", `${layout.ratio}%`);
  }, [layout.ratio, layout.multifile, layout.panes.length]);

  /**
   * The View menu's Appearance choice. It saves through `savePreferences`, the
   * Preferences dialog's write path, and the pure command applies through
   * `applyStoredPreference`; a refused write therefore leaves both the file and
   * the running theme on the stored preference, as the dialog's revert does.
   */
  const chooseAppearancePreference = useCallback(
    (preference: ThemePreference): void => {
      void chooseAppearance({
        preference,
        stored: settings.display.appearance,
        settings,
        root: browserThemeRoot(),
        save: savePreferences,
      });
    },
    [settings, savePreferences],
  );

  /**
   * Save All sends every dirty molecule through the close path's own save and
   * every dirty gel through its save channel. Nothing closes; a refusal keeps
   * the unsaved data and reports the reason.
   */
  const saveAll = useCallback(async (): Promise<void> => {
    const dirtyMolecules = snapshot.documents.some((document) => document.dirty);
    const dirtyGels = gel.tabs.some((tab) => gelTabDirty(tab));
    if (!dirtyMolecules && !dirtyGels) {
      store.publishStatus("No unsaved changes");
      return;
    }
    const molecules = await store.saveAllForWindowClose();
    if (!molecules.ok) {
      store.publishStatus(molecules.message);
      return;
    }
    const gels = await saveDirtyGelsHook();
    if (!gels.ok) {
      store.publishStatus(gels.message);
      return;
    }
    store.publishStatus("Saved all documents");
  }, [gel.tabs, saveDirtyGelsHook, snapshot.documents, store]);

  /**
   * Safe Close All: a dirty gel tab refuses before anything changes; dirty
   * molecule documents resolve through their prompts before any tab closes, and
   * clean gel tabs close only once every molecule document closed safely.
   */
  const closeAll = useCallback(async (): Promise<void> => {
    const refusal = gelCloseAllRefusal(gel.tabs);
    if (refusal !== null) {
      store.publishStatus(refusal);
      return;
    }
    const closed = await store.closeAllDocuments();
    if (!closed) return;
    const gels = await closeAllGels();
    if (!gels.ok) {
      store.publishStatus(gels.message);
    }
  }, [closeAllGels, gel.tabs, store]);

  const handleMenuAction = useMenuActions({
    gelActive,
    layout,
    activeDocumentModel,
    selectionSpans: snapshot.selection.spans,
    selectedPrimer,
    selectedFeature,
    selectedTranslation,
    enzymeNames,
    enzymeSetName,
    enzymeUserSets: settings.enzymeSets.userSets,
    appearance: settings.display.appearance,
    store,
    changeView,
    splitCurrent,
    closePaneAction,
    multifileAction,
    cutSelection,
    copySelection,
    pasteFromClipboard,
    pasteReverseComplement,
    saveAll,
    closeAll,
    beginAddPrimer,
    refuseForGel,
    saveActiveGel,
    closeActiveGel,
    exportEnzymeSet,
    chooseAppearance: chooseAppearancePreference,
    setters,
    setEnzymeSetMessage,
    setEnzymeNames,
    setPrimerRemoveId,
    setFeatureRemoveId,
    setHiddenEnzymes,
    toggleInfoPanel,
    openFind: find.openFind,
  });

  useShellShortcuts({
    store,
    platform,
    gelActive,
    menuOpen,
    dialogOpen: anyDialogOpen,
    cloningDialogOpen: cloningDialogOpen(open),
    dnaDocumentOpen,
    activeDocumentId: snapshot.activeDocumentId,
    activeDocumentModel,
    toggleSplit,
    changeView,
    toggleInfoPanel,
    refuseForGel,
    executeShortcut,
    executeMenuAction: handleMenuAction,
    setInsertLigationMode,
  });

  const isMacOS = useNativeMacMenu(menus, handleMenuAction);

  const workspaceInert = inertWhenOpen(anyDialogOpen);

  // Every dialog is mounted through the registry, so a feature slice adds or
  // changes one entry instead of editing this shell's render tree.
  const dialogEntries = useDialogEntries({
    store,
    snapshot,
    activeDocument,
    activeDocumentModel,
    exportTarget,
    traceDocuments,
    shellInfo,
    licenceInventory,
    settings,
    settingsError,
    enzymeNames,
    setEnzymeNames,
    exportEnzymeSet,
    importEnzymeSets,
    selectedPrimer,
    removeTarget,
    selectedFeature,
    removeFeatureTarget,
    selectedTranslation,
    setSelectedEntity,
    setSelectedTranslationId,
    open,
    close,
    openGoldenGateSettings: () => {
      setGoldenGateSettingsOpen(true);
    },
    savePreferences,
    createGel: createGelDocument,
    chooseSourceFile: openGelLaneSource,
    chooseGelFiles: chooseGelCreateFiles,
    recent,
    openRecentSource,
    openDroppedSource,
  });

  return (
    <div className={shellClassName(isMacOS)}>
      {!isMacOS && <MenuBar menus={menus} onAction={handleMenuAction} onOpenChange={setMenuOpen} />}
      <div
        className={workspaceClassName(shellState.railOpen)}
        ref={workspaceRef}
        {...workspaceInert}
      >
        <ProjectRailArea
          open={shellState.railOpen}
          documents={snapshot.documents}
          collection={collection}
          recent={recent}
          busy={snapshot.busy}
          hasActiveDocument={activeDocument !== null}
          railWidth={railWidth}
          onOpen={() => {
            void store.openDocument();
          }}
          onAddCurrent={() => {
            void store.libraryService.addActiveToCollection().then(() => refreshLibrary());
          }}
          onOpenCollection={(collectionId) => {
            void store.openCollectionEntry(collectionId).then(() => refreshLibrary());
          }}
          onRemoveCollection={(collectionId) => {
            void store.libraryService
              .removeCollectionEntry(collectionId)
              .then(() => refreshLibrary());
          }}
          onOpenRecent={(recentId) => {
            void store.openRecentFile(recentId).then(() => refreshLibrary());
          }}
          onResize={setRailWidth}
        />
        <div className="document-area">
          <DocumentTabs
            documents={snapshot.documents}
            gels={gelTabEntries(gel.tabs)}
            activeDocumentId={activeTabId(gel.activeId, snapshot.activeDocumentId)}
            onSelect={(id) => {
              if (gel.tabs.some((tab) => tab.token === id)) {
                gel.select(id);
                return;
              }
              activateDocument(id);
            }}
            onCloseTab={(id) => {
              if (gel.tabs.some((tab) => tab.token === id)) {
                void gel.closeTab(id);
                return;
              }
              void store.closeDocument(id);
            }}
            onClose={() => {
              if (activeGelTab !== null) void closeActiveGel();
              else void store.closeActive();
            }}
          />
          <Toolbar
            document={activeDocument}
            busy={snapshot.busy}
            infoOpen={shellState.infoOpen}
            railOpen={shellState.railOpen}
            hasSelection={snapshot.selection.spans.length > 0}
            hasCopySource={
              snapshot.selection.spans.length > 0 || store.selectedPrimerForActive() !== null
            }
            dnaDocumentOpen={dnaDocumentOpen}
            onSave={() => {
              void store.save();
            }}
            onUndo={() => {
              store.undo();
            }}
            onRedo={() => {
              store.redo();
            }}
            onCut={() => {
              void cutSelection();
            }}
            onCopy={() => {
              void copySelection();
            }}
            onPaste={() => {
              void pasteFromClipboard();
            }}
            onToggleInfo={toggleInfoPanel}
            onToggleRail={toggleRailPanel}
          />
          <div
            className={shellState.infoOpen ? "document-body document-body--info" : "document-body"}
            ref={documentBodyRef}
          >
            <ToolStrip
              documentId={dnaDocumentOpen ? snapshot.activeDocumentId : null}
              topology={activeViewerTopology(activeDocumentModel)}
            />
            <main className="document-view" aria-label="Document">
              {activeGelTab !== null ? (
                <GelView
                  key={activeGelTab.token}
                  document={activeGelTab.document}
                  documents={traceDocuments}
                  recent={recent}
                  onOpenRecent={openRecentSource}
                  onChooseFiles={openGelLaneSource}
                  savedRevision={activeGelTab.savedRevision}
                  busy={snapshot.busy}
                  saveMessage={gel.message}
                  onChange={(next) => {
                    gel.update(activeGelTab.token, next);
                  }}
                  onSave={(mode) => {
                    void saveActiveGel(mode);
                  }}
                  onCopy={(plan) => {
                    void store.copyGelFragmentList(plan);
                  }}
                  onExport={(plan) => {
                    void store.exportGelFragmentList(plan);
                  }}
                  onClose={() => {
                    void closeActiveGel();
                  }}
                />
              ) : layout.multifile ? (
                <MultifileMap
                  workspace={workspace}
                  generation={snapshot.generation}
                  documents={snapshot.documents}
                  activeDocumentId={snapshot.activeDocumentId}
                  enzymeNames={visibleEnzymeNames}
                  onAnnotationEdit={editAnnotationFromSurface}
                  surfaceCommands={surfaceCommands}
                  onActivate={activateMultifileDocument}
                  onClose={() => {
                    multifileAction(false);
                  }}
                  onSurfaceMounted={registerSurface}
                />
              ) : (
                <div
                  className="workspace-panes"
                  ref={panesRef}
                  data-orientation={layout.orientation}
                  data-pane-count={layout.panes.length}
                >
                  {layout.panes.map((pane, index) => (
                    <Fragment key={pane.id}>
                      {index > 0 && (
                        <Splitter
                          label="Resize document panes"
                          value={layout.ratio}
                          min={MIN_PANE_RATIO}
                          max={MAX_PANE_RATIO}
                          unit="percent"
                          orientation={
                            layout.orientation === "side-by-side" ? "vertical" : "horizontal"
                          }
                          onResize={(ratio) => {
                            setRatio(ratio);
                          }}
                        />
                      )}
                      <WorkspacePane
                        pane={pane}
                        layout={layout}
                        workspace={workspace}
                        documents={snapshot.documents}
                        generation={snapshot.generation}
                        mounts={mounts.get(pane.id) ?? []}
                        enzymeNames={enzymeNames}
                        enzymeSetName={enzymeSetName}
                        findBar={find.bar}
                        hiddenEnzymes={hiddenEnzymes}
                        selectionStart={selectionStart}
                        selectionSpans={snapshot.selection.spans}
                        onToggleEnzymeVisibility={toggleEnzymeVisibility}
                        selectedEntity={selectedEntity}
                        store={store}
                        applyPaneContext={applyPaneContext}
                        setHistoryMode={setHistoryMode}
                        selectEntity={selectEntity}
                        inspectEntity={inspectEntity}
                        setSelectedEntity={setSelectedEntity}
                        editEntity={editEntity}
                        requestRemoveFeature={requestRemoveFeature}
                        requestRemovePrimer={requestRemovePrimer}
                        editAnnotationFromSurface={editAnnotationFromSurface}
                        surfaceCommands={surfaceCommands}
                        registerSurface={registerSurface}
                        moveDocument={moveDocumentAction}
                        closePane={closePaneAction}
                        splitCurrent={splitCurrent}
                        multifile={multifileAction}
                        setters={setters}
                      />
                    </Fragment>
                  ))}
                </div>
              )}
            </main>
            {shellState.infoOpen && (
              <>
                <Splitter
                  label="Resize info panel"
                  value={infoWidth}
                  min={INFO_MIN_WIDTH}
                  max={INFO_MAX_WIDTH}
                  side="after"
                  onResize={setInfoWidth}
                />
                <InfoPanel
                  info={shellInfo}
                  document={activeDocument}
                  documentModel={activeDocumentModel}
                  history={activeHistory}
                  selectedEntity={selectedEntity}
                  openDocuments={snapshot.documents.length}
                  selection={snapshot.selection}
                  onSetProperties={(properties, name) =>
                    store.setDocumentProperties(properties, name)
                  }
                  onClose={closeInfoPanel}
                  onUpdateFeature={updateFeature}
                  onUpdatePrimer={updatePrimer}
                />
              </>
            )}
          </div>
        </div>
      </div>
      <SaveRefusalLayer
        snapshot={snapshot}
        activeDocument={activeDocument}
        onDismiss={() => {
          store.dismissSaveRefusal();
        }}
      />
      <StatusBar
        info={shellInfo}
        document={activeDocument}
        message={statusMessage(enzymeSetMessage, snapshot.message)}
        selectionLabel={selectionStatus}
        busy={snapshot.busy}
        enzymeSetName={enzymeSetName}
        enzymeCount={enzymeNames.length}
      />
      <DialogRegistry entries={dialogEntries} />
      <WindowCloseHost
        prompt={windowClose.prompt}
        onSaveAll={windowClose.saveAll}
        onDontSave={windowClose.dontSave}
        onCloseWithRecovery={windowClose.recovery}
        onCancel={windowClose.cancel}
      />
      {insertBases !== null && (
        <InsertBasesDialog
          draft={insertBases}
          onInsert={confirmInsertBases}
          onClose={cancelInsertBases}
        />
      )}
    </div>
  );
}
