import type { JSX, KeyboardEvent as ReactKeyboardEvent, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  DocumentProjectionSnapshot,
  DocumentWorkspace,
  OveSurfaceHandle,
  SurfaceCommands,
  VisibleResidueRange,
} from "@slapgene/ove-adapter";
import type { HistoryGraph, MoleculeDocument, Span } from "@slapgene/core";
import type { HistoryPrintPayload, HistoryPrintResponse } from "../../../shared/ipc";
import type { DocumentSummary, DocumentPanel } from "../document-store";
import type { FindBarView as FindBarBinding } from "../find-bar-model";
import {
  applyHistoryAction,
  type HistoryManagementOutcome,
  type HistoryManagementRequest,
  type HistoryActionContext,
  type HistoryActionItem,
} from "../history-actions-model";
import {
  emptyHistoryDisplayState,
  historyVisibilityForDisplay,
  type HistoryDisplayScope,
  type HistoryDisplayState,
  type HistoryVisibility,
} from "../history-display-state";
import { historyHighlightForSelection, historyHighlights } from "../history-highlight";
import type { HistoryPrimerInspectionResult } from "../history-inspection";
import {
  historyViewportsEqual,
  type HistoryAncestorOpenRequest,
  type HistoryPrimerOpenRequest,
  type HistoryViewport,
} from "../history-graph-model";
import { historyPrintDocument, type HistoryPrintDocument } from "../history-print-model";
import type { HistoryDisplayMode, PaneMount } from "../layout";
import { DEFAULT_HISTORY_DISPLAY_MODE, surfaceIdFor } from "../layout";
import { VIEWS, type ViewDefinition, type ViewId } from "../shell-state";
import type { EntityRef } from "../tables";
import {
  FeatureTableView,
  HistoryTableView,
  PrimerTableView,
  projectVisibleHistory,
  readHistoryTextMode,
  rememberHistoryTextMode,
} from "./DocumentTables";
import { EnzymeTableView } from "./EnzymeTableView";
import { FindBar } from "./FindBar";
import { ConfirmDialog } from "./ConfirmDialog";
import { HistoryActionsMenu } from "./HistoryActionsMenu";
import { HistoryGraphView, type HistoryGraphViewProps } from "./HistoryGraphView";
import { HistoryPrintView } from "./HistoryPrintView";
import { HistorySourceLegend } from "./HistorySourceLegend";
import { OveSurface } from "./OveSurface";
import { ViewerControls } from "./PlasmidViewControls";
import { SequenceMiniMap, type OverviewSeek } from "./SequenceMiniMap";
import { useDialogFocus } from "../dialog-focus";

import "./sequence-workspace.css";

interface ViewPanelProps {
  readonly activeView: ViewId;
  readonly workspace: DocumentWorkspace | null;
  readonly generation: number;
  readonly documents: readonly DocumentSummary[];
  /** Document surfaces this pane mounts; hidden entries retain OVE view state. */
  readonly mounts: readonly PaneMount[];
  readonly activeDocumentId: string | null;
  readonly activeDocumentModel: MoleculeDocument | null;
  readonly history: HistoryGraph | null;
  /** Session enzyme selection shared by the Enzymes view and digest dialogs. */
  readonly enzymeNames: readonly string[];
  /** Name of the set the session selection matches, or null for a custom one. */
  readonly enzymeSetName?: string | null;
  /** The active pane's Find bar; null on every other pane and when closed. */
  readonly findBar?: FindBarBinding | null;
  /** Session visibility set; a hidden enzyme keeps its rows but draws no map label. */
  readonly hiddenEnzymes?: readonly string[];
  /** 1-based start of the shell's current selection, for the distance sort. */
  readonly selectionStart?: number | null;
  /** The core selection in the pane's document, for the sequence mini map. */
  readonly selectionSpans: readonly Span[];
  /** A click on the sequence overview selects a feature or base in both views. */
  readonly onSeekOverview: (selection: OverviewSeek) => void;
  readonly onToggleEnzymeVisibility?: (enzyme: string) => void;
  readonly selectedEntity: EntityRef | null;
  /** Prefix for the tab strip and panel ids so two panes never share one id. */
  readonly idPrefix?: string;
  /** Stable pane identity used only for in-memory History display scoping. */
  readonly paneId?: string;
  /** History-only copy, export and print callbacks supplied by the host store. */
  readonly onCopyHistory?: () => void;
  readonly onExportHistory?: () => void;
  readonly onPrintHistory?: (payload: HistoryPrintPayload) => Promise<HistoryPrintResponse>;
  /**
   * This pane's History display. The shell passes the per-pane layout value;
   * the panel keeps a matching fallback for standalone mounts and tests.
   */
  readonly historyMode?: HistoryDisplayMode;
  readonly onHistoryModeChange?: (mode: HistoryDisplayMode) => void;
  /**
   * Session-only History hiding shared with the shell and scoped by
   * document and pane. Standalone mounts fall back to local state.
   */
  readonly historyDisplayState?: HistoryDisplayState;
  readonly onHistoryDisplayStateChange?: (state: HistoryDisplayState) => void;
  /** Project-only persistent retention operations for this pane's document. */
  readonly isProjectHistory?: boolean;
  readonly canUndoHistoryManagement?: boolean;
  readonly canRedoHistoryManagement?: boolean;
  readonly onHistoryManagementAction?: (
    request: HistoryManagementRequest,
  ) => HistoryManagementOutcome;
  readonly onSelectEntity: (ref: EntityRef | null, spans: readonly Span[]) => void;
  readonly onInspectEntity: (ref: EntityRef | null) => void;
  readonly onOpenAncestor?: (request: HistoryAncestorOpenRequest) => void;
  readonly onOpenPrimer?: (request: HistoryPrimerOpenRequest) => void;
  readonly historyPrimerInspection?: HistoryPrimerInspectionResult | null;
  readonly onCloseHistoryPrimerInspection?: () => void;
  readonly onShowEntity: (ref: EntityRef, spans: readonly Span[], view: "map" | "sequence") => void;
  readonly onEditEntity: (ref: EntityRef) => void;
  readonly onRemoveFeature: (featureId: string) => void;
  readonly onAddFeature: () => void;
  readonly onEditFeature: (featureId: string) => void;
  readonly onColorFeature: (featureId: string) => void;
  readonly onRemovePrimer: (primerId: string) => void;
  readonly onEditPrimer: (primerId: string) => void;
  /** A feature or primer edit gesture on a mounted OVE surface. */
  readonly onAnnotationEdit?: (kind: "feature" | "primer", annotationId: string) => void;
  /** Shell commands a surface's own context menus may reach. */
  readonly surfaceCommands?: SurfaceCommands;
  readonly onDiagnostic?: (message: string) => void;
  readonly onSurfaceMounted?: (
    surfaceId: string,
    panel: DocumentPanel,
    handle: OveSurfaceHandle,
  ) => () => void;
}

const PANELS: readonly DocumentPanel[] = ["map", "sequence"];
const NO_HIDDEN_EVENT_IDS: readonly string[] = [];

function documentEmptyState(viewHeading: string): JSX.Element {
  return (
    <div className="view-panel__surface" data-testid="document-empty-state">
      <div className="view-panel__badge">No document open</div>
      <h2 className="view-panel__heading visually-hidden">{viewHeading}</h2>
      <p className="view-panel__summary">
        Open a `.dna`, GenBank or `.sdna` file to render this view from the core document authority.
      </p>
      <p className="view-panel__next">
        File › Open Files… and the project rail Open File button use the typed document bridge.
      </p>
    </div>
  );
}

/** The pane's History display mode and its setter, with a local fallback. */
function useHistoryMode(
  mode: HistoryDisplayMode | undefined,
  onChange: ((mode: HistoryDisplayMode) => void) | undefined,
): readonly [HistoryDisplayMode, (mode: HistoryDisplayMode) => void] {
  const [fallback, setFallback] = useState<HistoryDisplayMode>(DEFAULT_HISTORY_DISPLAY_MODE);
  return [mode ?? fallback, onChange ?? setFallback];
}

/**
 * History Colors is a view value: the selected event's replaced and inserted
 * regions reach the live map through the session store. Clearing or moving the
 * selection drops them, and nothing here writes to the document.
 */
function useHistoryHighlight(
  activeDocumentId: string | null,
  selectedEntity: EntityRef | null,
  activeDocumentModel: MoleculeDocument | null,
  history: HistoryGraph | null,
): void {
  useEffect(() => {
    if (activeDocumentId === null) return;
    const entry = historyHighlightForSelection(selectedEntity, activeDocumentModel, history);
    if (entry === null) historyHighlights.clear(activeDocumentId);
    else historyHighlights.apply(activeDocumentId, entry.eventId, entry.layers);
  }, [activeDocumentId, activeDocumentModel, history, selectedEntity]);
}

/**
 * The active document's shared projection snapshot, when the pane's workspace
 * still owns that exact document object. A preview or a pane without a
 * workspace falls back to the consumers' own resolution instead of risking a
 * stale or cross-document snapshot.
 */
function projectionSnapshotFor(
  workspace: DocumentWorkspace | null,
  documentId: string | null,
  document: MoleculeDocument | null,
): DocumentProjectionSnapshot | null {
  if (workspace === null || documentId === null || document === null) return null;
  try {
    if (workspace.document(documentId) !== document) return null;
    return workspace.session(documentId).projectionSnapshotForCurrentDocument();
  } catch {
    return null;
  }
}

/** True when the map or sequence surface can mount for this view. */
function surfaceVisible(document: DocumentSummary | null, activeView: ViewId): boolean {
  return document !== null && (activeView === "map" || activeView === "sequence");
}

/** The surface wrapper's class list, hidden or shown. */
function surfaceClasses(showSurface: boolean): string {
  if (showSurface) return "document-surfaces";
  return "document-surfaces document-surfaces--hidden";
}

/** The view definition for a tab id; the first view is the fallback. */
function resolveView(activeView: ViewId): ViewDefinition {
  const view = VIEWS.find((candidate) => candidate.id === activeView) ?? VIEWS[0];
  if (view === undefined) throw new Error("no view definitions");
  return view;
}

/** The pane's active document summary, when it is open. */
function resolveDocument(
  documents: readonly DocumentSummary[],
  activeDocumentId: string | null,
): DocumentSummary | null {
  return documents.find((candidate) => candidate.documentId === activeDocumentId) ?? null;
}

/** The enzyme names that may draw labels: all of them, less the hidden set. */
function visibleEnzymeNames(
  enzymeNames: readonly string[],
  hiddenEnzymes: readonly string[] | undefined,
): readonly string[] {
  if (hiddenEnzymes === undefined) return enzymeNames;
  return enzymeNames.filter((name) => !hiddenEnzymes.includes(name));
}

/** The stored History viewport for the active document in this pane. */
function historyViewportForDocument(
  activeDocumentId: string | null,
  viewports: ReadonlyMap<string, HistoryViewport>,
): HistoryViewport | null {
  if (activeDocumentId === null) return null;
  return viewports.get(activeDocumentId) ?? null;
}

/** The mount the pane addresses, if this document is mounted here. */
function resolveMount(
  mounts: readonly PaneMount[],
  activeDocumentId: string | null,
): PaneMount | null {
  return mounts.find((mount) => mount.documentId === activeDocumentId) ?? null;
}

/** True when the map toolbar's shared controls address the mounted map surface. */
function showMapControlsFor(
  showSurface: boolean,
  document: DocumentSummary | null,
  mount: PaneMount | null,
  activeView: ViewId,
): boolean {
  if (!showSurface || document === null || mount === null) return false;
  return document.molecule === "dna" && activeView === "map";
}

/** Everything the panel body needs to choose one view. */
interface PanelContentInput {
  readonly view: ViewDefinition;
  readonly document: DocumentSummary | null;
  readonly activeView: ViewId;
  readonly activeDocumentModel: MoleculeDocument | null;
  readonly history: HistoryGraph | null;
  /** Canonical history filtered through the reversible display projection. */
  readonly visibleHistory: HistoryGraph | null;
  /** Hidden event IDs for this pane's exact display scope. */
  readonly hiddenEventIds: readonly string[];
  readonly resolvedHistoryMode: HistoryDisplayMode;
  readonly changeHistoryMode: (mode: HistoryDisplayMode) => void;
  readonly historyTextMode: boolean;
  readonly changeHistoryTextMode: (textMode: boolean) => void;
  readonly historyActionContext: HistoryActionContext | null;
  readonly historyActionsOpen: boolean;
  readonly toggleHistoryActions: () => void;
  readonly historyActionsTriggerRef: RefObject<HTMLButtonElement>;
  readonly onHistoryActionsTriggerKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  readonly closeHistoryActions: (reason: "escape" | "tab") => void;
  readonly onHistoryAction: (item: HistoryActionItem) => void;
  readonly historyManagementDialog: JSX.Element | null;
  readonly historyManagementMessage: string | null;
  readonly historyPrintOpen: boolean;
  readonly historyPrintBusy: boolean;
  readonly historyPrintMessage: string | null;
  readonly historyPrintDocument: HistoryPrintDocument | null;
  readonly historyPrintTriggerRef: RefObject<HTMLButtonElement>;
  readonly openHistoryPrint: () => void;
  readonly closeHistoryPrint: () => void;
  readonly requestHistoryPrint: (mode: "print" | "pdf") => void;
  readonly onCopyHistory: (() => void) | undefined;
  readonly onExportHistory: (() => void) | undefined;
  readonly enzymeNames: readonly string[];
  readonly enzymeSetName: string | null;
  readonly hiddenEnzymes: readonly string[] | undefined;
  readonly selectionStart: number | null | undefined;
  readonly onToggleEnzymeVisibility: ((enzyme: string) => void) | undefined;
  readonly selectedEntity: EntityRef | null;
  readonly onSelectEntity: (ref: EntityRef | null, spans: readonly Span[]) => void;
  readonly onShowEntity: (ref: EntityRef, spans: readonly Span[], view: "map" | "sequence") => void;
  readonly onInspectEntity: (ref: EntityRef | null) => void;
  readonly onEditEntity: (ref: EntityRef) => void;
  readonly historyViewport: HistoryViewport | null;
  readonly onHistoryViewportChange: (viewport: HistoryViewport) => void;
  readonly onOpenAncestor: ((request: HistoryAncestorOpenRequest) => void) | undefined;
  readonly onOpenPrimer: ((request: HistoryPrimerOpenRequest) => void) | undefined;
  readonly historyPrimerInspection: HistoryPrimerInspectionResult | null | undefined;
  readonly onCloseHistoryPrimerInspection: (() => void) | undefined;
  readonly onRemoveFeature: (featureId: string) => void;
  readonly onAddFeature: () => void;
  readonly onEditFeature: (featureId: string) => void;
  readonly onColorFeature: (featureId: string) => void;
  readonly onRemovePrimer: (primerId: string) => void;
  readonly onEditPrimer: (primerId: string) => void;
}

/** The selected view's body. */
function panelContent(input: PanelContentInput): JSX.Element {
  if (input.document === null) return documentEmptyState(input.view.heading);
  if (input.activeView === "enzymes") return enzymesContent(input);
  if (input.activeView === "features") return featuresContent(input);
  if (input.activeView === "primers") return primersContent(input);
  if (input.activeView === "history") return historyContent(input);
  return (
    <div className="view-panel__surface view-panel__surface--canvas">
      <p className="view-panel__caption" data-testid="view-caption">
        {input.view.heading} · {input.document.name} · revision {input.document.revision}
      </p>
    </div>
  );
}

/** The Enzymes table. */
function enzymesContent(input: PanelContentInput): JSX.Element {
  const { onToggleEnzymeVisibility } = input;
  return (
    <EnzymeTableView
      document={input.activeDocumentModel}
      enzymeNames={input.enzymeNames}
      enzymeSetName={input.enzymeSetName}
      hiddenEnzymes={input.hiddenEnzymes ?? []}
      selectionStart={input.selectionStart ?? null}
      {...(onToggleEnzymeVisibility === undefined ? {} : { onToggleEnzymeVisibility })}
    />
  );
}

/** The Features table, or the empty state before a model exists. */
function featuresContent(input: PanelContentInput): JSX.Element {
  if (input.activeDocumentModel === null) return documentEmptyState(input.view.heading);
  return (
    <FeatureTableView
      document={input.activeDocumentModel}
      selected={input.selectedEntity}
      onSelect={input.onSelectEntity}
      onShow={input.onShowEntity}
      onEdit={input.onEditEntity}
      onRemoveFeature={input.onRemoveFeature}
      onAddFeature={input.onAddFeature}
      onEditFeature={input.onEditFeature}
      onColorFeature={input.onColorFeature}
    />
  );
}

/** The Primers table, or the empty state before a model exists. */
function primersContent(input: PanelContentInput): JSX.Element {
  if (input.activeDocumentModel === null) return documentEmptyState(input.view.heading);
  return (
    <PrimerTableView
      document={input.activeDocumentModel}
      selected={input.selectedEntity}
      onSelect={input.onSelectEntity}
      onShow={input.onShowEntity}
      onEdit={input.onEditEntity}
      onRemovePrimer={input.onRemovePrimer}
      onEditPrimer={input.onEditPrimer}
    />
  );
}

function selectedHistoryEventId(input: PanelContentInput): string | null {
  return input.selectedEntity?.kind === "history" ? input.selectedEntity.id : null;
}

function historyPrintContent(
  input: PanelContentInput,
  document: HistoryPrintDocument,
): JSX.Element {
  return (
    <>
      <HistoryPrintView
        document={document}
        busy={input.historyPrintBusy}
        onPrint={() => {
          input.requestHistoryPrint("print");
        }}
        onExportPdf={() => {
          input.requestHistoryPrint("pdf");
        }}
        onCancel={input.closeHistoryPrint}
      />
      {input.historyPrintMessage === null ? null : (
        <p role="status" data-testid="history-print-status">
          {input.historyPrintMessage}
        </p>
      )}
    </>
  );
}

const HISTORY_TOOLBAR_BUTTON_STYLE = {
  minHeight: "var(--og-space-9)",
  minWidth: "var(--og-space-9)",
} as const;

function historyToolbarContent(
  input: PanelContentInput,
  graphMode: boolean,
  textMode: boolean,
): JSX.Element {
  return (
    <div
      className="view-panel__history-toolbar"
      role="group"
      aria-label="History display mode"
      style={
        graphMode
          ? {
              margin: "8px 8px 0",
              padding: 0,
              gap: "4px",
              flexWrap: "wrap",
            }
          : undefined
      }
    >
      <button
        type="button"
        className="view-panel__mode-toggle"
        style={HISTORY_TOOLBAR_BUTTON_STYLE}
        aria-pressed={graphMode}
        data-testid="history-mode-toggle"
        onClick={() => {
          input.changeHistoryMode(graphMode ? "table" : "graph");
        }}
      >
        Graphical history
      </button>
      <button
        type="button"
        className="view-panel__mode-toggle"
        style={HISTORY_TOOLBAR_BUTTON_STYLE}
        aria-pressed={textMode}
        aria-label="History as text"
        title="Show the History tree as text"
        data-testid="history-text-mode-toggle"
        onClick={() => {
          if (textMode) {
            input.changeHistoryTextMode(false);
            return;
          }
          input.changeHistoryTextMode(true);
          input.changeHistoryMode("table");
        }}
      >
        Text
      </button>
      <div style={{ position: "relative", display: "inline-flex" }}>
        <button
          ref={input.historyActionsTriggerRef}
          type="button"
          className="view-panel__mode-toggle"
          style={HISTORY_TOOLBAR_BUTTON_STYLE}
          aria-haspopup="menu"
          aria-expanded={input.historyActionsOpen}
          data-testid="history-actions-trigger"
          onClick={input.toggleHistoryActions}
          onKeyDown={input.onHistoryActionsTriggerKeyDown}
        >
          History Actions
        </button>
        {input.historyActionsOpen && input.historyActionContext !== null ? (
          <div
            style={{
              position: "absolute",
              top: "100%",
              right: 0,
              zIndex: 10,
              display: "flex",
              flexDirection: "column",
              alignItems: "stretch",
              gap: "2px",
              padding: "4px",
              border: "1px solid var(--og-color-border-subtle)",
              borderRadius: "var(--og-radius-md)",
              background: "var(--og-color-surface-raised)",
              minWidth: "220px",
            }}
          >
            <HistoryActionsMenu
              context={input.historyActionContext}
              onAction={input.onHistoryAction}
              onClose={input.closeHistoryActions}
            />
          </div>
        ) : null}
      </div>
      <button
        ref={input.historyPrintTriggerRef}
        type="button"
        className="view-panel__mode-toggle"
        style={HISTORY_TOOLBAR_BUTTON_STYLE}
        aria-label="Print History…"
        data-testid="history-print-open"
        disabled={input.history === null}
        onClick={input.openHistoryPrint}
      >
        Print
      </button>
      {!graphMode && !textMode ? (
        <span className="view-panel__mode-hint">Table of recorded events</span>
      ) : null}
      {input.historyManagementMessage !== null ? (
        <span className="modal__error" role="alert" data-testid="history-management-message">
          {input.historyManagementMessage}
        </span>
      ) : null}
    </div>
  );
}

function historyLegendContribution(
  graphMode: boolean,
  visibleHistory: HistoryGraph,
): HistoryGraph | null {
  // Small graph trees must keep their fit-to-pane height; the dense
  // contribution legend remains available in table/text modes and on large
  // pannable graphs.
  if (!graphMode) return visibleHistory;
  return visibleHistory.events.length < 12 ? null : visibleHistory;
}

/** The History view: actions, modes, the graph/table and the text/print views. */
function historyContent(input: PanelContentInput): JSX.Element {
  const history = input.history;
  if (history === null) {
    const hasOpaqueHistoryPacket = input.document?.historyWarning !== undefined;
    return (
      <>
        {historyToolbarContent(input, false, false)}
        <div
          className="view-panel__surface"
          data-testid="history-no-graph"
          role={hasOpaqueHistoryPacket ? "status" : undefined}
        >
          {hasOpaqueHistoryPacket
            ? "History packet is present but was not imported into the History graph. SlapGene retains it as opaque metadata and refuses saving this .dna file because History cannot be preserved safely."
            : "No History graph is present for this document. History management undo remains available when the last action erased the graph."}
        </div>
        {input.historyManagementDialog}
      </>
    );
  }
  if (input.historyPrintOpen && input.historyPrintDocument !== null) {
    return historyPrintContent(input, input.historyPrintDocument);
  }
  const graphMode = input.resolvedHistoryMode === "graph";
  const textMode = !graphMode && input.historyTextMode;
  const visibleHistory = input.visibleHistory ?? history;
  return (
    <>
      <HistorySourceLegend
        history={visibleHistory}
        contributionGraph={historyLegendContribution(graphMode, visibleHistory)}
        selectedEventId={selectedHistoryEventId(input)}
      />
      {historyToolbarContent(input, graphMode, textMode)}
      <HistoryBody
        input={input}
        history={history}
        visibleHistory={visibleHistory}
        graphMode={graphMode}
      />
      {input.historyManagementDialog}
    </>
  );
}

function useViewPanelViewport(activeDocumentId: string | null): {
  readonly viewport: VisibleResidueRange | null;
  readonly historyViewport: HistoryViewport | null;
  readonly reportViewport: (range: VisibleResidueRange | null) => void;
  readonly changeHistoryViewport: (next: HistoryViewport) => void;
} {
  const [viewportState, setViewportState] = useState<{
    readonly documentId: string;
    readonly range: VisibleResidueRange;
  } | null>(null);
  const [historyViewports, setHistoryViewports] = useState<ReadonlyMap<string, HistoryViewport>>(
    () => new Map(),
  );
  const activeDocumentIdRef = useRef(activeDocumentId);
  activeDocumentIdRef.current = activeDocumentId;
  const reportViewport = useCallback((range: VisibleResidueRange | null): void => {
    const documentId = activeDocumentIdRef.current;
    if (range === null || documentId === null) {
      setViewportState(null);
      return;
    }
    setViewportState({ documentId, range });
  }, []);
  const changeHistoryViewport = useCallback((next: HistoryViewport): void => {
    const documentId = activeDocumentIdRef.current;
    if (documentId === null) return;
    setHistoryViewports((current) => {
      const previous = current.get(documentId);
      if (previous !== undefined && historyViewportsEqual(previous, next)) return current;
      const updated = new Map(current);
      updated.set(documentId, next);
      return updated;
    });
  }, []);
  return {
    viewport: viewportFor(viewportState, activeDocumentId),
    historyViewport: historyViewportForDocument(activeDocumentId, historyViewports),
    reportViewport,
    changeHistoryViewport,
  };
}

function mapControlsToolbar(
  visible: boolean,
  document: DocumentSummary | null,
  mount: PaneMount | null,
): JSX.Element | null {
  if (!visible || document === null || mount === null) return null;
  return (
    <div className="view-panel__viewer-toolbar">
      <ViewerControls
        surfaceKey={surfaceIdFor(document.documentId, "map", mount.variant)}
        topology={document.topology}
        displayKey={document.documentId}
        compact
      />
    </div>
  );
}

function documentSurface({
  key,
  workspace,
  mount,
  generation,
  documents,
  showSurface,
  activeDocumentId,
  activeView,
  mapEnzymeNames,
  reportViewport,
  onAnnotationEdit,
  surfaceCommands,
  onDiagnostic,
  onSurfaceMounted,
}: {
  readonly key: string;
  readonly workspace: DocumentWorkspace;
  readonly mount: PaneMount;
  readonly generation: number;
  readonly documents: readonly DocumentSummary[];
  readonly showSurface: boolean;
  readonly activeDocumentId: string | null;
  readonly activeView: ViewId;
  readonly mapEnzymeNames: readonly string[];
  readonly reportViewport: (range: VisibleResidueRange | null) => void;
  readonly onAnnotationEdit: ViewPanelProps["onAnnotationEdit"];
  readonly surfaceCommands: ViewPanelProps["surfaceCommands"];
  readonly onDiagnostic: ViewPanelProps["onDiagnostic"];
  readonly onSurfaceMounted: ViewPanelProps["onSurfaceMounted"];
}): JSX.Element {
  const documentActive = mount.documentId === activeDocumentId;
  const facts = mountFacts(documents, mount.documentId);
  return (
    <div
      key={key}
      className={
        documentActive
          ? "document-surfaces__document document-surfaces__document--active"
          : "document-surfaces__document"
      }
      data-document-id={mount.documentId}
      data-active={documentActive ? "true" : "false"}
    >
      {PANELS.map((panel) => (
        <OveSurface
          key={`${mount.documentId}-${panel}-${mount.variant}-${generation}`}
          workspace={workspace}
          documentId={mount.documentId}
          panel={panel}
          variant={mount.variant}
          visible={showSurface && documentActive && activeView === panel}
          active={documentActive && activeView === panel}
          revision={facts.revision}
          topology={facts.topology}
          mapEnzymes={mapEnzymeNames}
          {...(panel === "sequence"
            ? { onVisibleRangeChange: reportViewport, reportVisibleRange: documentActive }
            : {})}
          {...(onAnnotationEdit === undefined ? {} : { onAnnotationEdit })}
          {...(surfaceCommands === undefined ? {} : { commands: surfaceCommands })}
          {...(onDiagnostic === undefined ? {} : { onDiagnostic })}
          {...(onSurfaceMounted === undefined ? {} : { onSurfaceMounted })}
        />
      ))}
    </div>
  );
}

function documentSurfaceStack(args: {
  readonly workspace: DocumentWorkspace | null;
  readonly mounts: readonly PaneMount[];
  readonly generation: number;
  readonly documents: readonly DocumentSummary[];
  readonly showSurface: boolean;
  readonly activeDocumentId: string | null;
  readonly activeView: ViewId;
  readonly mapEnzymeNames: readonly string[];
  readonly reportViewport: (range: VisibleResidueRange | null) => void;
  readonly onAnnotationEdit: ViewPanelProps["onAnnotationEdit"];
  readonly surfaceCommands: ViewPanelProps["surfaceCommands"];
  readonly onDiagnostic: ViewPanelProps["onDiagnostic"];
  readonly onSurfaceMounted: ViewPanelProps["onSurfaceMounted"];
}): JSX.Element | null {
  if (args.workspace === null || args.mounts.length === 0) return null;
  const workspace = args.workspace;
  return (
    <div className={surfaceClasses(args.showSurface)} aria-hidden={!args.showSurface}>
      {args.mounts.map((mount) =>
        documentSurface({
          key: `${mount.documentId}-${mount.variant}-${args.generation}`,
          workspace,
          mount,
          generation: args.generation,
          documents: args.documents,
          showSurface: args.showSurface,
          activeDocumentId: args.activeDocumentId,
          activeView: args.activeView,
          mapEnzymeNames: args.mapEnzymeNames,
          reportViewport: args.reportViewport,
          onAnnotationEdit: args.onAnnotationEdit,
          surfaceCommands: args.surfaceCommands,
          onDiagnostic: args.onDiagnostic,
          onSurfaceMounted: args.onSurfaceMounted,
        }),
      )}
    </div>
  );
}

function historyLinkProps(
  input: PanelContentInput,
): Pick<
  HistoryGraphViewProps,
  "onOpenAncestor" | "onOpenPrimer" | "primerInspection" | "onClosePrimerInspection"
> {
  return {
    ...(input.onOpenAncestor === undefined ? {} : { onOpenAncestor: input.onOpenAncestor }),
    ...(input.onOpenPrimer === undefined ? {} : { onOpenPrimer: input.onOpenPrimer }),
    ...(input.historyPrimerInspection === undefined
      ? {}
      : { primerInspection: input.historyPrimerInspection }),
    ...(input.onCloseHistoryPrimerInspection === undefined
      ? {}
      : { onClosePrimerInspection: input.onCloseHistoryPrimerInspection }),
  };
}

/** The graph when it can be drawn, else the table or text. */
function HistoryBody({
  input,
  history,
  visibleHistory,
  graphMode,
}: {
  readonly input: PanelContentInput;
  readonly history: HistoryGraph;
  readonly visibleHistory: HistoryGraph;
  readonly graphMode: boolean;
}): JSX.Element {
  if (graphMode && input.activeDocumentModel !== null) {
    return historyGraphBody(input, visibleHistory);
  }
  if (!graphMode) return historyTableBody(input, history, visibleHistory);
  return documentEmptyState(input.view.heading);
}

function historyGraphBody(input: PanelContentInput, visibleHistory: HistoryGraph): JSX.Element {
  const document = input.activeDocumentModel;
  if (document === null) return documentEmptyState(input.view.heading);
  if (visibleHistory.events.length === 0) {
    return (
      <div className="view-panel__surface" data-testid="history-empty-visible">
        No History operations are currently visible. Use Show Entire History to restore them.
      </div>
    );
  }
  return (
    <HistoryGraphView
      document={document}
      history={visibleHistory}
      selected={input.selectedEntity}
      onSelect={input.onInspectEntity}
      viewport={input.historyViewport}
      onViewportChange={input.onHistoryViewportChange}
      {...historyLinkProps(input)}
    />
  );
}

function historyTableBody(
  input: PanelContentInput,
  history: HistoryGraph,
  visibleHistory: HistoryGraph,
): JSX.Element {
  return (
    <HistoryTableView
      history={history}
      visibleHistory={visibleHistory}
      hiddenEventIds={input.hiddenEventIds}
      selected={input.selectedEntity}
      onSelect={input.onInspectEntity}
      onEdit={input.onEditEntity}
      {...(input.onOpenAncestor === undefined ? {} : { onOpenAncestor: input.onOpenAncestor })}
      {...(input.onOpenPrimer === undefined ? {} : { onOpenPrimer: input.onOpenPrimer })}
      {...(input.historyPrimerInspection === undefined
        ? {}
        : { primerInspection: input.historyPrimerInspection })}
      {...(input.onCloseHistoryPrimerInspection === undefined
        ? {}
        : { onClosePrimerInspection: input.onCloseHistoryPrimerInspection })}
      textMode={input.historyTextMode}
      onTextModeChange={input.changeHistoryTextMode}
      {...(input.onCopyHistory === undefined ? {} : { onCopyHistory: input.onCopyHistory })}
      {...(input.onExportHistory === undefined ? {} : { onExportHistory: input.onExportHistory })}
      onPrintHistory={input.openHistoryPrint}
    />
  );
}

/** One document's revision and topology as the surface mount reads them. */
function mountFacts(
  documents: readonly DocumentSummary[],
  documentId: string,
): { readonly revision: number; readonly topology: "linear" | "circular" } {
  const entry = documents.find((candidate) => candidate.documentId === documentId);
  return {
    revision: entry?.revision ?? 0,
    topology: entry?.topology ?? "circular",
  };
}

/** The viewport that belongs to the active document, or null. */
function viewportFor(
  state: { readonly documentId: string; readonly range: VisibleResidueRange } | null,
  activeDocumentId: string | null,
): VisibleResidueRange | null {
  if (state === null || state.documentId !== activeDocumentId) return null;
  return state.range;
}

/**
 * Mount the Sequence overview on the first Sequence visit for the active
 * document, then keep it mounted (hidden) while another view is active, so Map
 * and Sequence switches reuse the same read-only OVE surface.
 */
function useSequenceOverviewMount(
  activeView: ViewId,
  activeDocumentId: string | null,
  activeDocumentModel: MoleculeDocument | null,
): { readonly mounted: boolean; readonly hidden: boolean } {
  const [overviewDocumentId, setOverviewDocumentId] = useState<string | null>(null);
  useEffect(() => {
    setOverviewDocumentId((current) => {
      if (activeView === "sequence" && activeDocumentId !== null) return activeDocumentId;
      return current === activeDocumentId ? current : null;
    });
  }, [activeView, activeDocumentId]);
  const hidden = activeView !== "sequence";
  const mounted =
    activeDocumentModel !== null &&
    (!hidden || (overviewDocumentId !== null && overviewDocumentId === activeDocumentId));
  return { mounted, hidden };
}

/**
 * The circular overview under the Sequence body, when a document is open.
 * Once mounted for this document it stays mounted (hidden) across view
 * switches so the read-only OVE surface is not rebuilt on every Sequence entry.
 */
function sequenceMiniMapContent(
  mounted: boolean,
  hidden: boolean,
  document: MoleculeDocument | null,
  preparedProjection: DocumentProjectionSnapshot | null,
  viewport: VisibleResidueRange | null,
  selectionSpans: readonly Span[],
  selectedEntity: EntityRef | null,
  onSeek: (selection: OverviewSeek) => void,
): JSX.Element | null {
  if (!mounted || document === null) return null;
  return (
    <SequenceMiniMap
      document={document}
      preparedProjection={preparedProjection}
      viewport={viewport}
      selectionSpans={selectionSpans}
      selectedFeatureId={selectedEntity?.kind === "feature" ? selectedEntity.id : null}
      onSeek={onSeek}
      hidden={hidden}
    />
  );
}

function HistoryTrimDepthDialog({
  onApply,
  onClose,
}: {
  readonly onApply: (ancestorLevels: number) => HistoryManagementOutcome;
  readonly onClose: () => void;
}): JSX.Element {
  const dialogRef = useDialogFocus(onClose);
  const [depthText, setDepthText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const apply = (): void => {
    const ancestorLevels = Number(depthText);
    if (
      depthText.trim().length === 0 ||
      !Number.isSafeInteger(ancestorLevels) ||
      ancestorLevels < 0
    ) {
      setError("Enter a non-negative whole-number ancestor depth.");
      return;
    }
    const result = onApply(ancestorLevels);
    if (result.ok) {
      onClose();
      return;
    }
    setError(result.message);
  };
  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal history-trim-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="history-trim-dialog-title"
        data-testid="history-trim-dialog"
      >
        <header className="modal__header">
          <h2 id="history-trim-dialog-title">Trim History</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal__body">
          <p className="modal__hint">
            Keep this many ancestor levels for each History branch. The current molecular state and
            revision are unchanged.
          </p>
          <label className="modal__field">
            <span>Ancestor levels to keep</span>
            <input
              type="number"
              min="0"
              step="1"
              inputMode="numeric"
              value={depthText}
              data-testid="history-trim-depth"
              onChange={(event) => {
                setDepthText(event.target.value);
                setError(null);
              }}
            />
          </label>
          {error !== null && (
            <p className="modal__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="modal__footer">
          <button type="button" className="link-button" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="primary-button" onClick={apply}>
            Trim History
          </button>
        </div>
      </section>
    </div>
  );
}

/** The docked Find bar, present only on the active pane with a document. */
function findBarContent(
  findBar: FindBarBinding | null,
  document: DocumentSummary | null,
): JSX.Element | null {
  if (findBar === null || document === null) return null;
  return <FindBar view={findBar} />;
}

/**
 * In-memory History display state for one pane. Hide/show is scoped by
 * document and pane through E's pure model and never touches the store,
 * document revision, History payload or storage.
 */
function dispatchDisplayHistoryAction(args: {
  readonly item: HistoryActionItem;
  readonly history: HistoryGraph;
  readonly selectedEventId: string | null;
  readonly display: HistoryDisplayState;
  readonly scope: HistoryDisplayScope;
  readonly setDisplay: (state: HistoryDisplayState) => void;
}): void {
  const next = applyHistoryAction(
    {
      history: args.history,
      selectedEventId: args.selectedEventId,
      display: args.display,
      scope: args.scope,
    },
    args.item.id,
  );
  if (next !== args.display) args.setDisplay(next);
}

function dispatchManagementHistoryAction(args: {
  readonly item: HistoryActionItem;
  readonly selectedEventId: string | null;
  readonly openTrim: () => void;
  readonly openErase: (
    request: Extract<
      HistoryManagementRequest,
      { action: "erase-all" | "erase-selected-ancestors" }
    >,
  ) => void;
  readonly runManagement: (request: HistoryManagementRequest) => HistoryManagementOutcome;
}): void {
  switch (args.item.id) {
    case "trim-history":
      args.openTrim();
      return;
    case "erase-selected-ancestors":
      if (args.selectedEventId !== null) {
        args.openErase({ action: "erase-selected-ancestors", eventId: args.selectedEventId });
      }
      return;
    case "erase-all":
      args.openErase({ action: "erase-all" });
      return;
    case "undo-management":
    case "redo-management":
      args.runManagement({ action: args.item.id });
      return;
    default:
      return;
  }
}

function dispatchHistoryAction(args: {
  readonly item: HistoryActionItem;
  readonly context: HistoryActionContext;
  readonly setDisplay: (state: HistoryDisplayState) => void;
  readonly closeMenu: () => void;
  readonly clearMessage: () => void;
  readonly openTrim: () => void;
  readonly openErase: (
    request: Extract<
      HistoryManagementRequest,
      { action: "erase-all" | "erase-selected-ancestors" }
    >,
  ) => void;
  readonly runManagement: (request: HistoryManagementRequest) => HistoryManagementOutcome;
}): void {
  args.closeMenu();
  args.clearMessage();
  if (!args.item.enabled) return;
  if (args.item.id === "hide-selected-ancestors" || args.item.id === "show-entire") {
    if (args.context.history !== null) {
      dispatchDisplayHistoryAction({
        item: args.item,
        history: args.context.history,
        selectedEventId: args.context.selectedEventId,
        display: args.context.display,
        scope: args.context.scope,
        setDisplay: args.setDisplay,
      });
    }
    return;
  }
  dispatchManagementHistoryAction({
    item: args.item,
    selectedEventId: args.context.selectedEventId,
    openTrim: args.openTrim,
    openErase: args.openErase,
    runManagement: args.runManagement,
  });
}

function historyActionContextFor(args: {
  readonly activeDocumentId: string | null;
  readonly history: HistoryGraph | null;
  readonly selectedEventId: string | null;
  readonly display: HistoryDisplayState;
  readonly scope: HistoryDisplayScope;
  readonly isProjectHistory: boolean;
  readonly canUndoHistoryManagement: boolean;
  readonly canRedoHistoryManagement: boolean;
}): HistoryActionContext | null {
  if (args.activeDocumentId === null) return null;
  return {
    history: args.history,
    selectedEventId: args.selectedEventId,
    display: args.display,
    scope: args.scope,
    isProject: args.isProjectHistory,
    canUndoManagement: args.canUndoHistoryManagement,
    canRedoManagement: args.canRedoHistoryManagement,
  };
}

function visibilityForHistory(
  history: HistoryGraph | null,
  display: HistoryDisplayState,
  scope: HistoryDisplayScope,
): HistoryVisibility | null {
  return history === null ? null : historyVisibilityForDisplay(display, history, scope);
}

function visibleHistoryFor(
  history: HistoryGraph | null,
  visibility: HistoryVisibility | null,
): HistoryGraph | null {
  if (history === null) return null;
  if (visibility === null || visibility.hiddenEventIds.length === 0) return history;
  return projectVisibleHistory(history, visibility);
}

function printDocumentForHistory(
  history: HistoryGraph | null,
  printOptions: Parameters<typeof historyPrintDocument>[1],
): HistoryPrintDocument | null {
  return history === null ? null : historyPrintDocument(history, printOptions);
}

type PendingHistoryErase = Extract<
  HistoryManagementRequest,
  { action: "erase-all" | "erase-selected-ancestors" }
>;

function historyManagementDialogFor(args: {
  readonly trimOpen: boolean;
  readonly pendingErase: PendingHistoryErase | null;
  readonly onClose: () => void;
  readonly onApply: (request: HistoryManagementRequest) => HistoryManagementOutcome;
}): JSX.Element | null {
  if (args.trimOpen) {
    return (
      <HistoryTrimDepthDialog
        onClose={args.onClose}
        onApply={(ancestorLevels) => args.onApply({ action: "trim-history", ancestorLevels })}
      />
    );
  }
  const pendingErase = args.pendingErase;
  if (pendingErase === null) return null;
  const eraseAll = pendingErase.action === "erase-all";
  return (
    <ConfirmDialog
      title={eraseAll ? "Erase All History?" : "Erase Selected History?"}
      message={
        eraseAll
          ? "This removes the project's entire History graph. The current molecule is unchanged. You can undo this History-management action."
          : "This removes the selected History operation and its exclusive ancestors. The current molecule is unchanged. You can undo this History-management action."
      }
      confirmLabel="Erase History"
      testId="history-management-erase-confirm"
      onConfirm={() => args.onApply(pendingErase).ok}
      onClose={args.onClose}
    />
  );
}

function useHistoryViewState(args: {
  readonly activeDocumentId: string | null;
  readonly activeView: ViewId;
  readonly history: HistoryGraph | null;
  readonly idPrefix: string;
  readonly paneId: string | undefined;
  readonly selectedEntity: EntityRef | null;
  readonly displayState: HistoryDisplayState | undefined;
  readonly onDisplayStateChange: ((state: HistoryDisplayState) => void) | undefined;
  readonly isProjectHistory: boolean;
  readonly canUndoHistoryManagement: boolean;
  readonly canRedoHistoryManagement: boolean;
  readonly onHistoryManagementAction:
    | ((request: HistoryManagementRequest) => HistoryManagementOutcome)
    | undefined;
  readonly onPrintHistory:
    | ((payload: HistoryPrintPayload) => Promise<HistoryPrintResponse>)
    | undefined;
}): {
  readonly visibleHistory: HistoryGraph | null;
  readonly hiddenEventIds: readonly string[];
  readonly historyTextMode: boolean;
  readonly changeHistoryTextMode: (textMode: boolean) => void;
  readonly historyActionContext: HistoryActionContext | null;
  readonly historyActionsOpen: boolean;
  readonly toggleHistoryActions: () => void;
  readonly historyActionsTriggerRef: RefObject<HTMLButtonElement>;
  readonly onHistoryActionsTriggerKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
  readonly closeHistoryActions: (reason: "escape" | "tab") => void;
  readonly onHistoryAction: (item: HistoryActionItem) => void;
  readonly historyManagementDialog: JSX.Element | null;
  readonly historyManagementMessage: string | null;
  readonly historyPrintOpen: boolean;
  readonly historyPrintBusy: boolean;
  readonly historyPrintMessage: string | null;
  readonly historyPrintDocument: HistoryPrintDocument | null;
  readonly historyPrintTriggerRef: RefObject<HTMLButtonElement>;
  readonly openHistoryPrint: () => void;
  readonly closeHistoryPrint: () => void;
  readonly requestHistoryPrint: (mode: "print" | "pdf") => void;
} {
  const {
    activeDocumentId,
    activeView,
    history,
    idPrefix,
    paneId,
    selectedEntity,
    displayState,
    onDisplayStateChange,
    isProjectHistory,
    canUndoHistoryManagement,
    canRedoHistoryManagement,
    onHistoryManagementAction,
    onPrintHistory,
  } = args;
  const [fallbackDisplayState, setFallbackDisplayState] =
    useState<HistoryDisplayState>(emptyHistoryDisplayState);
  const historyDisplayState = displayState ?? fallbackDisplayState;
  const setHistoryDisplayState = onDisplayStateChange ?? setFallbackDisplayState;
  const [historyActionsOpen, setHistoryActionsOpen] = useState(false);
  const historyActionsTriggerRef = useRef<HTMLButtonElement>(null);
  const [historyTextMode, setHistoryTextMode] = useState<boolean>(readHistoryTextMode);
  const [historyPrintOpen, setHistoryPrintOpen] = useState(false);
  const [historyPrintBusy, setHistoryPrintBusy] = useState(false);
  const [historyPrintMessage, setHistoryPrintMessage] = useState<string | null>(null);
  const historyPrintTriggerRef = useRef<HTMLButtonElement>(null);
  const restoreHistoryPrintFocusRef = useRef(false);
  const historyPrintRequestRef = useRef(0);
  const [trimHistoryOpen, setTrimHistoryOpen] = useState(false);
  const [pendingErase, setPendingErase] = useState<PendingHistoryErase | null>(null);
  const [historyManagementMessage, setHistoryManagementMessage] = useState<string | null>(null);
  const paneKey = paneId ?? idPrefix;
  const selectedEventId = selectedEntity?.kind === "history" ? selectedEntity.id : null;
  const historyScope = useMemo<HistoryDisplayScope>(
    () => ({ documentId: activeDocumentId ?? "", paneId: paneKey }),
    [activeDocumentId, paneKey],
  );
  const historyActionContext = useMemo<HistoryActionContext | null>(() => {
    return historyActionContextFor({
      activeDocumentId,
      history,
      selectedEventId,
      display: historyDisplayState,
      scope: historyScope,
      isProjectHistory,
      canUndoHistoryManagement,
      canRedoHistoryManagement,
    });
  }, [
    activeDocumentId,
    history,
    selectedEventId,
    historyDisplayState,
    historyScope,
    isProjectHistory,
    canUndoHistoryManagement,
    canRedoHistoryManagement,
  ]);
  const visibility = useMemo(
    () => visibilityForHistory(history, historyDisplayState, historyScope),
    [history, historyDisplayState, historyScope],
  );
  const hiddenEventIds = visibility?.hiddenEventIds ?? NO_HIDDEN_EVENT_IDS;
  const visibleHistory = useMemo(
    () => visibleHistoryFor(history, visibility),
    [history, visibility],
  );
  const printOptions = useMemo(
    () => (hiddenEventIds.length === 0 ? undefined : { hiddenEventIds }),
    [hiddenEventIds],
  );
  const historyPrintDocumentForView = useMemo(
    () => printDocumentForHistory(history, printOptions),
    [history, printOptions],
  );
  const changeHistoryTextMode = useCallback((next: boolean): void => {
    setHistoryTextMode(next);
    rememberHistoryTextMode(next);
  }, []);
  const toggleHistoryActions = useCallback((): void => {
    setHistoryActionsOpen((open) => !open);
  }, []);
  const closeHistoryActions = useCallback((reason: "escape" | "tab"): void => {
    setHistoryActionsOpen(false);
    if (reason === "escape") historyActionsTriggerRef.current?.focus();
  }, []);
  const onHistoryActionsTriggerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
      if (event.key === "Escape" && historyActionsOpen) {
        event.preventDefault();
        closeHistoryActions("escape");
        return;
      }
      if (event.key === "Tab" && historyActionsOpen) {
        closeHistoryActions("tab");
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      setHistoryActionsOpen(true);
    },
    [closeHistoryActions, historyActionsOpen],
  );
  const runHistoryManagement = useCallback(
    (request: HistoryManagementRequest): HistoryManagementOutcome => {
      const outcome = onHistoryManagementAction?.(request) ?? {
        ok: false as const,
        message: "History management is not available in this document pane",
      };
      setHistoryManagementMessage(outcome.ok ? null : outcome.message);
      return outcome;
    },
    [onHistoryManagementAction],
  );
  const onHistoryAction = useCallback(
    (item: HistoryActionItem): void => {
      dispatchHistoryAction({
        item,
        context: historyActionContext ?? {
          history,
          selectedEventId,
          display: historyDisplayState,
          scope: historyScope,
          isProject: isProjectHistory,
          canUndoManagement: canUndoHistoryManagement,
          canRedoManagement: canRedoHistoryManagement,
        },
        setDisplay: setHistoryDisplayState,
        closeMenu: () => {
          historyActionsTriggerRef.current?.focus();
          setHistoryActionsOpen(false);
        },
        clearMessage: () => setHistoryManagementMessage(null),
        openTrim: () => setTrimHistoryOpen(true),
        openErase: setPendingErase,
        runManagement: runHistoryManagement,
      });
    },
    [
      history,
      historyActionContext,
      selectedEventId,
      historyDisplayState,
      historyScope,
      isProjectHistory,
      canUndoHistoryManagement,
      canRedoHistoryManagement,
      runHistoryManagement,
      setHistoryDisplayState,
    ],
  );
  const closeManagementDialog = useCallback((): void => {
    setTrimHistoryOpen(false);
    setPendingErase(null);
    setHistoryManagementMessage(null);
  }, []);
  const historyManagementDialog = historyManagementDialogFor({
    trimOpen: trimHistoryOpen,
    pendingErase,
    onClose: closeManagementDialog,
    onApply: runHistoryManagement,
  });
  const openHistoryPrint = useCallback((): void => {
    historyPrintRequestRef.current += 1;
    restoreHistoryPrintFocusRef.current = false;
    setHistoryActionsOpen(false);
    setHistoryPrintMessage(null);
    setHistoryPrintBusy(false);
    setHistoryPrintOpen(true);
  }, []);
  const closeHistoryPrint = useCallback((): void => {
    historyPrintRequestRef.current += 1;
    restoreHistoryPrintFocusRef.current = true;
    setHistoryPrintOpen(false);
    setHistoryPrintMessage(null);
    setHistoryPrintBusy(false);
  }, []);
  const requestHistoryPrint = useCallback(
    (mode: "print" | "pdf"): void => {
      if (historyPrintBusy) return;
      if (historyPrintDocumentForView === null || onPrintHistory === undefined) {
        setHistoryPrintMessage("History printing is not available");
        return;
      }
      const requestId = historyPrintRequestRef.current + 1;
      historyPrintRequestRef.current = requestId;
      setHistoryPrintBusy(true);
      setHistoryPrintMessage(null);
      void onPrintHistory({ html: historyPrintDocumentForView.html, mode })
        .then((response) => {
          if (requestId !== historyPrintRequestRef.current) return;
          setHistoryPrintMessage(
            response.ok
              ? response.mode === "print"
                ? "History print job sent"
                : `Exported History PDF (${String(response.bytes)} bytes)`
              : response.message,
          );
        })
        .catch(() => {
          if (requestId !== historyPrintRequestRef.current) return;
          setHistoryPrintMessage("History printing failed");
        })
        .finally(() => {
          if (requestId !== historyPrintRequestRef.current) return;
          setHistoryPrintBusy(false);
        });
    },
    [historyPrintBusy, historyPrintDocumentForView, onPrintHistory],
  );
  useEffect(() => {
    if (historyPrintOpen || !restoreHistoryPrintFocusRef.current) return;
    restoreHistoryPrintFocusRef.current = false;
    if (activeView === "history") historyPrintTriggerRef.current?.focus();
  }, [activeView, historyPrintOpen]);
  useEffect(() => {
    historyPrintRequestRef.current += 1;
    restoreHistoryPrintFocusRef.current = false;
    setHistoryActionsOpen(false);
    setHistoryPrintOpen(false);
    setHistoryPrintMessage(null);
    setHistoryPrintBusy(false);
    setTrimHistoryOpen(false);
    setPendingErase(null);
    setHistoryManagementMessage(null);
  }, [activeDocumentId]);
  useEffect(() => {
    if (activeView === "history") return;
    historyPrintRequestRef.current += 1;
    restoreHistoryPrintFocusRef.current = false;
    setHistoryActionsOpen(false);
    setHistoryPrintOpen(false);
    setHistoryPrintBusy(false);
    setTrimHistoryOpen(false);
    setPendingErase(null);
  }, [activeView]);
  return {
    visibleHistory,
    hiddenEventIds,
    historyTextMode,
    changeHistoryTextMode,
    historyActionContext,
    historyActionsOpen,
    toggleHistoryActions,
    historyActionsTriggerRef,
    onHistoryActionsTriggerKeyDown,
    closeHistoryActions,
    onHistoryAction,
    historyManagementDialog,
    historyManagementMessage,
    historyPrintOpen,
    historyPrintBusy,
    historyPrintMessage,
    historyPrintDocument: historyPrintDocumentForView,
    historyPrintTriggerRef,
    openHistoryPrint,
    closeHistoryPrint,
    requestHistoryPrint,
  };
}

/**
 * Document view panel for one pane. Map and Sequence mount the pinned OVE
 * surfaces for the pane's document; Features, Primers, Enzymes and History
 * render real tables (the Enzymes table lists the science site search for the
 * session's selected catalog enzymes).
 */
export function ViewPanel({
  activeView,
  workspace,
  generation,
  documents,
  mounts,
  activeDocumentId,
  activeDocumentModel,
  history,
  enzymeNames,
  enzymeSetName = null,
  findBar = null,
  hiddenEnzymes,
  selectionStart,
  selectionSpans,
  onSeekOverview,
  onToggleEnzymeVisibility,
  selectedEntity,
  idPrefix = "view",
  paneId,
  onCopyHistory,
  onExportHistory,
  onPrintHistory,
  historyMode,
  onHistoryModeChange,
  historyDisplayState,
  onHistoryDisplayStateChange,
  isProjectHistory = false,
  canUndoHistoryManagement = false,
  canRedoHistoryManagement = false,
  onHistoryManagementAction,
  onSelectEntity,
  onInspectEntity,
  onOpenAncestor,
  onOpenPrimer,
  historyPrimerInspection,
  onCloseHistoryPrimerInspection,
  onShowEntity,
  onEditEntity,
  onRemoveFeature,
  onAddFeature,
  onEditFeature,
  onColorFeature,
  onRemovePrimer,
  onEditPrimer,
  onAnnotationEdit,
  surfaceCommands,
  onDiagnostic,
  onSurfaceMounted,
}: ViewPanelProps): JSX.Element {
  const [resolvedHistoryMode, changeHistoryMode] = useHistoryMode(historyMode, onHistoryModeChange);
  const { viewport, historyViewport, reportViewport, changeHistoryViewport } =
    useViewPanelViewport(activeDocumentId);
  useHistoryHighlight(activeDocumentId, selectedEntity, activeDocumentModel, history);
  const historyView = useHistoryViewState({
    activeDocumentId,
    activeView,
    history,
    idPrefix,
    paneId,
    selectedEntity,
    displayState: historyDisplayState,
    onDisplayStateChange: onHistoryDisplayStateChange,
    isProjectHistory,
    canUndoHistoryManagement,
    canRedoHistoryManagement,
    onHistoryManagementAction,
    onPrintHistory,
  });
  const overview = useSequenceOverviewMount(activeView, activeDocumentId, activeDocumentModel);
  const view = resolveView(activeView);
  const document = resolveDocument(documents, activeDocumentId);
  const showSurface = surfaceVisible(document, activeView);
  const preparedProjection = projectionSnapshotFor(
    workspace,
    activeDocumentId,
    activeDocumentModel,
  );
  // A hidden enzyme keeps its rows in the Enzymes view and only stops drawing
  // map labels, so the mounted surfaces receive the visible subset.
  const mapEnzymeNames = visibleEnzymeNames(enzymeNames, hiddenEnzymes);

  // The map tab's shared circular/linear and Display controls address the same
  // surface the pane mounts, including the duplicated document's own variant.
  const activeMount = resolveMount(mounts, activeDocumentId);
  const showMapControls = showMapControlsFor(showSurface, document, activeMount, activeView);

  const content = panelContent({
    view,
    document,
    activeView,
    activeDocumentModel,
    history,
    visibleHistory: historyView.visibleHistory,
    hiddenEventIds: historyView.hiddenEventIds,
    resolvedHistoryMode,
    changeHistoryMode,
    historyTextMode: historyView.historyTextMode,
    changeHistoryTextMode: historyView.changeHistoryTextMode,
    historyActionContext: historyView.historyActionContext,
    historyActionsOpen: historyView.historyActionsOpen,
    toggleHistoryActions: historyView.toggleHistoryActions,
    historyActionsTriggerRef: historyView.historyActionsTriggerRef,
    onHistoryActionsTriggerKeyDown: historyView.onHistoryActionsTriggerKeyDown,
    closeHistoryActions: historyView.closeHistoryActions,
    onHistoryAction: historyView.onHistoryAction,
    historyManagementDialog: historyView.historyManagementDialog,
    historyManagementMessage: historyView.historyManagementMessage,
    historyPrintOpen: historyView.historyPrintOpen,
    historyPrintBusy: historyView.historyPrintBusy,
    historyPrintMessage: historyView.historyPrintMessage,
    historyPrintDocument: historyView.historyPrintDocument,
    historyPrintTriggerRef: historyView.historyPrintTriggerRef,
    openHistoryPrint: historyView.openHistoryPrint,
    closeHistoryPrint: historyView.closeHistoryPrint,
    requestHistoryPrint: historyView.requestHistoryPrint,
    onCopyHistory,
    onExportHistory,
    enzymeNames,
    enzymeSetName,
    hiddenEnzymes,
    selectionStart,
    onToggleEnzymeVisibility,
    selectedEntity,
    onSelectEntity,
    onShowEntity,
    onInspectEntity,
    onEditEntity,
    historyViewport,
    onHistoryViewportChange: changeHistoryViewport,
    onOpenAncestor,
    onOpenPrimer,
    historyPrimerInspection,
    onCloseHistoryPrimerInspection,
    onRemoveFeature,
    onAddFeature,
    onEditFeature,
    onColorFeature,
    onRemovePrimer,
    onEditPrimer,
  });

  return (
    <section
      className={activeView === "sequence" ? "view-panel view-panel--sequence" : "view-panel"}
      id={`${idPrefix}-panel-${view.id}`}
      role="tabpanel"
      aria-labelledby={`${idPrefix}-tab-${view.id}`}
      tabIndex={0}
      data-view={view.id}
    >
      {mapControlsToolbar(showMapControls, document, activeMount)}
      {findBarContent(findBar, document)}
      <div className="view-panel__body">
        {content}
        {documentSurfaceStack({
          workspace,
          mounts,
          generation,
          documents,
          showSurface,
          activeDocumentId,
          activeView,
          mapEnzymeNames,
          reportViewport,
          onAnnotationEdit,
          surfaceCommands,
          onDiagnostic,
          onSurfaceMounted,
        })}
      </div>
      {sequenceMiniMapContent(
        overview.mounted,
        overview.hidden,
        activeDocumentModel,
        preparedProjection,
        viewport,
        selectionSpans,
        selectedEntity,
        onSeekOverview,
      )}
    </section>
  );
}
