/**
 * One document pane: its view tabs, its pane actions and the panel body.
 *
 * This is presentation over a `PaneMount` list and the layout the shell owns.
 * Every write the pane's controls make goes back through a callback the shell
 * passes in, so the component holds no state and the pane's DOM (its root
 * class names and `data-*` attributes) is decided here, once.
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type JSX } from "react";
import { MultifileMapIcon, SplitSideBySideIcon, SplitTopBottomIcon } from "./icons";
import { IconButton } from "@slapgene/ui";
import type { DocumentWorkspace, OveSurfaceHandle, SurfaceCommands } from "@slapgene/ove-adapter";
import type { Span } from "@slapgene/core";
import type { DialogSetters } from "../dialog-state";
import { workspaceDocument, workspaceHistory } from "../document-reads";
import type { DocumentPanel, DocumentStore, DocumentSummary } from "../document-store";
import type { FindBarView } from "../find-bar-model";
import type { HistoryDisplayState } from "../history-display-state";
import type { HistoryPrimerInspectionResult } from "../history-inspection";
import type { HistoryManagementOutcome, HistoryManagementRequest } from "../history-actions-model";
import type {
  HistoryDisplayMode,
  PaneId,
  PaneMount,
  PaneState,
  SplitOrientation,
  WorkspaceLayout,
} from "../layout";
import type { ViewId } from "../shell-state";
import type { EntityRef } from "../tables";
import { ViewPanel } from "./ViewPanel";
import type { OverviewSeek } from "./SequenceMiniMap";
import { ViewTabs } from "./ViewTabs";

interface WorkspacePaneProps {
  readonly pane: PaneState;
  readonly layout: WorkspaceLayout;
  readonly workspace: DocumentWorkspace | null;
  /** Every open document's summary, for the surface mount facts. */
  readonly documents: readonly DocumentSummary[];
  readonly generation: number;
  /** Document surfaces this pane mounts; hidden entries retain OVE view state. */
  readonly mounts: readonly PaneMount[];
  readonly enzymeNames: readonly string[];
  readonly enzymeSetName: string | null;
  /** The shell's Find bar, shown only by the active pane. */
  readonly findBar?: FindBarView | null;
  readonly hiddenEnzymes: readonly string[];
  /** 1-based start of the shell's current selection, for the distance sort. */
  readonly selectionStart: number | null;
  /** The core selection, for the sequence mini map. */
  readonly selectionSpans: readonly Span[];
  readonly onToggleEnzymeVisibility: (enzyme: string) => void;
  readonly selectedEntity: EntityRef | null;
  readonly store: DocumentStore;
  /** Focus one pane, optionally switching the view it shows. */
  readonly applyPaneContext: (target: WorkspaceLayout, paneId: PaneId, view?: ViewId) => void;
  readonly setHistoryMode: (paneId: PaneId, mode: HistoryDisplayMode) => void;
  readonly selectEntity: (ref: EntityRef | null, spans: readonly Span[]) => void;
  readonly inspectEntity: (ref: EntityRef | null) => void;
  readonly setSelectedEntity: (ref: EntityRef | null) => void;
  readonly editEntity: (ref: EntityRef) => void;
  readonly requestRemoveFeature: (featureId: string) => void;
  readonly requestRemovePrimer: (primerId: string) => void;
  readonly editAnnotationFromSurface: (kind: "feature" | "primer", annotationId: string) => void;
  readonly surfaceCommands: SurfaceCommands;
  readonly registerSurface: (
    surfaceId: string,
    panel: DocumentPanel,
    handle: OveSurfaceHandle,
  ) => () => void;
  readonly moveDocument: () => void;
  readonly closePane: (paneId: PaneId) => void;
  readonly splitCurrent: (orientation: SplitOrientation) => void;
  readonly multifile: (open: boolean) => void;
  readonly setters: DialogSetters;
}

function paneLabel(paneId: PaneId): string {
  return paneId === "primary" ? "Document pane 1" : "Document pane 2";
}

function runHistoryManagement(
  store: DocumentStore,
  request: HistoryManagementRequest,
): HistoryManagementOutcome {
  switch (request.action) {
    case "trim-history":
      return store.trimHistoryByDepth(request.ancestorLevels);
    case "erase-selected-ancestors":
      return store.eraseHistoryEventAndAncestors(request.eventId);
    case "erase-all":
      return store.eraseHistory();
    case "undo-management":
      return store.undoHistoryManagement();
    case "redo-management":
      return store.redoHistoryManagement();
  }
}

function usePaneHistoryManagement(args: {
  readonly pane: PaneState;
  readonly layout: WorkspaceLayout;
  readonly workspace: DocumentWorkspace | null;
  readonly documents: readonly DocumentSummary[];
  readonly store: DocumentStore;
  readonly applyPaneContext: WorkspacePaneProps["applyPaneContext"];
}): {
  readonly isProjectHistory: boolean;
  readonly canUndoHistoryManagement: boolean;
  readonly canRedoHistoryManagement: boolean;
  readonly applyHistoryManagement: (request: HistoryManagementRequest) => HistoryManagementOutcome;
} {
  const { pane, layout, workspace, documents, store, applyPaneContext } = args;
  const projectHistory = documents.some(
    (document) =>
      document.documentId === pane.documentId && document.formatId === "opengene-project",
  );
  const isProjectHistory = pane.documentId !== null && projectHistory;
  const canUndoHistoryManagement =
    pane.documentId !== null &&
    isProjectHistory &&
    (workspace?.authorityRef().canUndoHistoryManagement(pane.documentId) ?? false);
  const canRedoHistoryManagement =
    pane.documentId !== null &&
    isProjectHistory &&
    (workspace?.authorityRef().canRedoHistoryManagement(pane.documentId) ?? false);
  const applyHistoryManagement = useCallback(
    (request: HistoryManagementRequest): HistoryManagementOutcome => {
      if (pane.documentId === null) {
        return { ok: false, message: "Open a document before managing History" };
      }
      applyPaneContext(layout, pane.id, "history");
      const result = runHistoryManagement(store, request);
      if (!result.ok) store.publishStatus(result.message);
      return result;
    },
    [applyPaneContext, layout, pane.documentId, pane.id, store],
  );
  return {
    isProjectHistory,
    canUndoHistoryManagement,
    canRedoHistoryManagement,
    applyHistoryManagement,
  };
}

/** One pane: focus capture on the section, the view tabs, and the panel body. */
export function WorkspacePane({
  pane,
  layout,
  workspace,
  documents,
  generation,
  mounts,
  enzymeNames,
  enzymeSetName,
  findBar = null,
  hiddenEnzymes,
  selectionStart,
  selectionSpans,
  onToggleEnzymeVisibility,
  selectedEntity,
  store,
  applyPaneContext,
  setHistoryMode,
  selectEntity,
  inspectEntity,
  setSelectedEntity,
  editEntity,
  requestRemoveFeature,
  requestRemovePrimer,
  editAnnotationFromSurface,
  surfaceCommands,
  registerSurface,
  moveDocument,
  closePane,
  splitCurrent,
  multifile,
  setters,
}: WorkspacePaneProps): JSX.Element {
  const paneModel = workspaceDocument(workspace, pane.documentId);
  const paneHistory = workspaceHistory(workspace, pane.documentId);
  const isActive = pane.id === layout.activePaneId;
  const split = layout.panes.length > 1;
  const other = layout.panes.find((candidate) => candidate.id !== pane.id) ?? null;
  const canMove =
    split && other !== null && pane.documentId !== null && other.documentId !== pane.documentId;
  const idPrefix = `view-${pane.id}`;
  const hasDocument = documents.length > 0;
  const historyManagement = usePaneHistoryManagement({
    pane,
    layout,
    workspace,
    documents,
    store,
    applyPaneContext,
  });
  const historyDisplayState = useSyncExternalStore(
    store.subscribe,
    () => store.historyDisplayState(),
    () => store.historyDisplayState(),
  );
  const [historyPrimerInspection, setHistoryPrimerInspection] =
    useState<HistoryPrimerInspectionResult | null>(null);
  useEffect(() => {
    setHistoryPrimerInspection(null);
  }, [pane.documentId]);
  const historyScope = useMemo(
    () => ({ documentId: pane.documentId ?? "", paneId: pane.id }),
    [pane.documentId, pane.id],
  );
  const changeHistoryDisplayState = useCallback(
    (next: HistoryDisplayState): void => {
      store.setHistoryDisplayState(next);
    },
    [store],
  );
  /**
   * A click on the linear overview selects the feature or base and reveals it
   * in the sequence row and the map. Selection is view state: no command, no
   * revision.
   */
  const seekOverview = (selection: OverviewSeek): void => {
    if (pane.documentId === null) return;
    setSelectedEntity(
      selection.featureId === null ? null : { kind: "feature", id: selection.featureId },
    );
    store.selectSpans(selection.spans, "sequence");
    store.reveal(pane.documentId, "sequence");
    store.reveal(pane.documentId, "map");
  };
  return (
    <section
      className={isActive ? "workspace-pane workspace-pane--active" : "workspace-pane"}
      data-testid="workspace-pane"
      data-pane-id={pane.id}
      data-active={isActive ? "true" : "false"}
      aria-label={paneLabel(pane.id)}
      onPointerDownCapture={() => {
        if (!isActive) applyPaneContext(layout, pane.id);
      }}
    >
      <div className="workspace-pane__bar">
        <ViewTabs
          activeView={pane.view}
          idPrefix={idPrefix}
          onChange={(view) => {
            applyPaneContext(layout, pane.id, view);
          }}
        />
        <div className="workspace-pane__actions" role="group" aria-label="Pane actions">
          {split ? (
            <>
              <IconButton
                label="Move document to other pane"
                testId="pane-move"
                unavailable={!canMove}
                unavailableReason="Both panes already show this document"
                onClick={moveDocument}
              >
                <span aria-hidden="true">⇄</span>
              </IconButton>
              <IconButton label="Close pane" testId="pane-close" onClick={() => closePane(pane.id)}>
                <span aria-hidden="true">×</span>
              </IconButton>
            </>
          ) : (
            <>
              <IconButton
                label="Split side by side"
                testId="pane-split-side-by-side"
                unavailable={!hasDocument}
                unavailableReason="Open a document before splitting the window"
                onClick={() => splitCurrent("side-by-side")}
              >
                <SplitSideBySideIcon />
              </IconButton>
              <IconButton
                label="Split top and bottom"
                testId="pane-split-top-and-bottom"
                unavailable={!hasDocument}
                unavailableReason="Open a document before splitting the window"
                onClick={() => splitCurrent("top-and-bottom")}
              >
                <SplitTopBottomIcon />
              </IconButton>
            </>
          )}
          <IconButton
            label="Multifile map"
            testId="pane-multifile"
            pressed={layout.multifile}
            unavailable={!hasDocument}
            unavailableReason="Open a document to show its map"
            onClick={() => multifile(true)}
          >
            <MultifileMapIcon />
          </IconButton>
        </div>
      </div>
      <ViewPanel
        activeView={pane.view}
        workspace={workspace}
        generation={generation}
        documents={documents}
        mounts={mounts}
        activeDocumentId={pane.documentId}
        activeDocumentModel={paneModel}
        history={paneHistory}
        enzymeNames={enzymeNames}
        enzymeSetName={enzymeSetName}
        findBar={isActive ? findBar : null}
        hiddenEnzymes={hiddenEnzymes}
        selectionStart={selectionStart}
        selectionSpans={selectionSpans}
        onSeekOverview={seekOverview}
        onToggleEnzymeVisibility={onToggleEnzymeVisibility}
        selectedEntity={selectedEntity}
        idPrefix={idPrefix}
        paneId={pane.id}
        onCopyHistory={() => {
          void store.copyHistory(historyScope);
        }}
        onExportHistory={() => {
          void store.exportHistory(historyScope);
        }}
        onPrintHistory={(payload) => store.printHistory(payload, historyScope.documentId)}
        historyMode={pane.historyMode}
        onHistoryModeChange={(mode) => {
          setHistoryMode(pane.id, mode);
        }}
        historyDisplayState={historyDisplayState}
        onHistoryDisplayStateChange={changeHistoryDisplayState}
        isProjectHistory={historyManagement.isProjectHistory}
        canUndoHistoryManagement={historyManagement.canUndoHistoryManagement}
        canRedoHistoryManagement={historyManagement.canRedoHistoryManagement}
        onHistoryManagementAction={historyManagement.applyHistoryManagement}
        onOpenAncestor={(request) => {
          if (pane.documentId === null) return;
          void store.recoverHistoryAncestor(pane.documentId, request);
        }}
        onOpenPrimer={(request) => {
          if (pane.documentId === null) return;
          setHistoryPrimerInspection(store.inspectHistoryPrimer(pane.documentId, request));
        }}
        historyPrimerInspection={historyPrimerInspection}
        onCloseHistoryPrimerInspection={() => {
          setHistoryPrimerInspection(null);
        }}
        onSelectEntity={(ref, spans) => {
          applyPaneContext(layout, pane.id);
          selectEntity(ref, spans);
        }}
        onInspectEntity={inspectEntity}
        onShowEntity={(ref, spans, view) => {
          applyPaneContext(layout, pane.id, view);
          setSelectedEntity(ref);
          store.selectSpans(spans, view);
        }}
        onEditEntity={editEntity}
        onRemoveFeature={requestRemoveFeature}
        onAddFeature={() => {
          setters.setFeatureEditor("add");
        }}
        onEditFeature={(featureId) => {
          setSelectedEntity({ kind: "feature", id: featureId });
          setters.setFeatureEditor("edit");
        }}
        onColorFeature={(featureId) => {
          setSelectedEntity({ kind: "feature", id: featureId });
          setters.setFeatureColorOpen(true);
        }}
        onRemovePrimer={requestRemovePrimer}
        onEditPrimer={(primerId) => {
          setSelectedEntity({ kind: "primer", id: primerId });
          setters.setPrimerEditor("edit");
        }}
        onAnnotationEdit={editAnnotationFromSurface}
        surfaceCommands={surfaceCommands}
        onSurfaceMounted={registerSurface}
      />
    </section>
  );
}
