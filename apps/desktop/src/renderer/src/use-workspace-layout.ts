/**
 * The document-area pane layout: which documents the panes show, which pane is
 * active, the multifile summary and the pane ratio.
 *
 * The layout names documents by id and owns none of them; the store stays the
 * authority. Two effects here fire on an active-document change and their order
 * matters: the reconcile effect runs first and writes the pane's document, then
 * the addressed-surface effect reads the layout it wrote. Reversed, the second
 * would address the previous pane's surface for one commit, which is a visible
 * Inspector flash.
 *
 * `activateDocument` clears the active gel through `onClearGel`, a stable
 * callback from the shell, so this hook does not depend on the gel hook.
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import type { DocumentPanel, DocumentShellSnapshot, DocumentStore } from "./document-store";
import {
  INITIAL_LAYOUT,
  activePane,
  closePane,
  focusPane,
  moveToOtherPane,
  paneFor,
  paneMounts,
  reconcileLayout,
  setMultifile,
  setPaneDocument,
  setPaneHistoryMode,
  setPaneView,
  setRatio as withRatio,
  splitPane,
  surfaceIdFor,
  surfaceVariantFor,
  type HistoryDisplayMode,
  type PaneId,
  type PaneMount,
  type SplitOrientation,
  type WorkspaceLayout,
} from "./layout";
import { panelForView, type ViewId } from "./shell-state";

interface WorkspaceLayoutHook {
  readonly layout: WorkspaceLayout;
  readonly openDocumentIds: readonly string[];
  readonly mounts: ReadonlyMap<PaneId, readonly PaneMount[]>;
  readonly applyPaneContext: (target: WorkspaceLayout, paneId: PaneId, view?: ViewId) => void;
  readonly changeView: (view: ViewId) => void;
  readonly split: (orientation: SplitOrientation) => void;
  readonly closePane: (paneId: PaneId) => void;
  readonly moveDocument: () => void;
  readonly multifile: (open: boolean) => void;
  readonly toggleSplit: () => void;
  readonly activateDocument: (id: string) => void;
  readonly activateMultifile: (id: string) => void;
  readonly setHistoryMode: (paneId: PaneId, mode: HistoryDisplayMode) => void;
  readonly setRatio: (ratio: number) => void;
  readonly activeView: ViewId;
}

export function useWorkspaceLayout(args: {
  readonly store: DocumentStore;
  readonly snapshot: DocumentShellSnapshot;
  readonly onClearGel: () => void;
  readonly onActiveView: (view: ViewId) => void;
}): WorkspaceLayoutHook {
  const { store, snapshot, onClearGel, onActiveView } = args;
  const [layout, setLayout] = useState<WorkspaceLayout>(INITIAL_LAYOUT);

  const openDocumentIds = useMemo(
    () => snapshot.documents.map((document) => document.documentId),
    [snapshot.documents],
  );

  /**
   * Address one pane: focus it, make its document the workspace active
   * document, point shell gestures at its own surface, and optionally switch
   * its view. Every caller passes the layout it is acting on, so a reducer
   * result is never read through stale state.
   */
  const applyPaneContext = useCallback(
    (target: WorkspaceLayout, paneId: PaneId, view?: ViewId): void => {
      const pane = paneFor(target, paneId);
      if (pane === null) return;
      const panel: DocumentPanel =
        view === undefined ? pane.panel : (panelForView(view) ?? pane.panel);
      if (pane.documentId !== null) {
        store.setAddressedSurface(
          pane.documentId,
          surfaceIdFor(pane.documentId, panel, surfaceVariantFor(target, paneId, pane.documentId)),
        );
        store.setActivePanel(panel);
        store.activate(pane.documentId);
      }
      setLayout((current) => {
        let next = focusPane(current, paneId);
        if (view !== undefined) next = setPaneView(next, paneId, view);
        return next;
      });
    },
    [store],
  );

  const changeView = useCallback(
    (view: ViewId): void => {
      applyPaneContext(layout, layout.activePaneId, view);
    },
    [applyPaneContext, layout],
  );

  const split = useCallback(
    (orientation: SplitOrientation): void => {
      const next = splitPane(layout, orientation, openDocumentIds);
      if (next === layout) return;
      setLayout(next);
      applyPaneContext(next, next.activePaneId);
    },
    [applyPaneContext, layout, openDocumentIds],
  );

  const closePaneAction = useCallback(
    (paneId: PaneId): void => {
      const next = closePane(layout, paneId);
      if (next === layout) return;
      setLayout(next);
      applyPaneContext(next, next.activePaneId);
    },
    [applyPaneContext, layout],
  );

  const moveDocument = useCallback((): void => {
    const next = moveToOtherPane(layout);
    if (next === layout) return;
    setLayout(next);
    applyPaneContext(next, next.activePaneId);
  }, [applyPaneContext, layout]);

  const multifile = useCallback(
    (open: boolean): void => {
      const next = setMultifile(layout, open);
      if (next === layout) return;
      setLayout(next);
      if (open) {
        const documentId = snapshot.activeDocumentId;
        if (documentId !== null) {
          store.setAddressedSurface(documentId, surfaceIdFor(documentId, "map"));
          store.setActivePanel("map");
        }
      } else {
        applyPaneContext(next, next.activePaneId);
      }
    },
    [applyPaneContext, layout, snapshot.activeDocumentId, store],
  );

  const toggleSplit = useCallback((): void => {
    if (layout.panes.length > 1) closePaneAction(layout.activePaneId);
    else split("side-by-side");
  }, [closePaneAction, layout, split]);

  const activateDocument = useCallback(
    (documentId: string): void => {
      onClearGel();
      store.activate(documentId);
      const pane = paneFor(layout, layout.activePaneId);
      if (pane !== null) {
        store.setAddressedSurface(
          documentId,
          surfaceIdFor(documentId, pane.panel, surfaceVariantFor(layout, pane.id, documentId)),
        );
      }
      setLayout((current) => setPaneDocument(current, current.activePaneId, documentId));
    },
    [layout, onClearGel, store],
  );

  const activateMultifile = useCallback(
    (documentId: string): void => {
      store.setAddressedSurface(documentId, surfaceIdFor(documentId, "map"));
      store.setActivePanel("map");
      store.activate(documentId);
      setLayout((current) => setPaneDocument(current, current.activePaneId, documentId));
    },
    [store],
  );

  const setHistoryMode = useCallback((paneId: PaneId, mode: HistoryDisplayMode): void => {
    setLayout((current) => setPaneHistoryMode(current, paneId, mode));
  }, []);

  const setRatio = useCallback((ratio: number): void => {
    setLayout((current) => withRatio(current, ratio));
  }, []);

  const mounts = useMemo(() => paneMounts(layout, openDocumentIds), [layout, openDocumentIds]);

  // A document opened, closed or activated elsewhere (dialog, shortcut, project
  // rail) is shown by the active pane, and a pane whose document closed takes
  // the new active document instead of going blank. This runs before the
  // addressed-surface effect below, which reads the layout it wrote.
  useEffect(() => {
    setLayout((current) => reconcileLayout(current, openDocumentIds, snapshot.activeDocumentId));
  }, [openDocumentIds, snapshot.activeDocumentId]);

  // Shell gestures and the Inspector follow the focused pane's own surface.
  useEffect(() => {
    if (layout.multifile) {
      const documentId = snapshot.activeDocumentId;
      if (documentId === null) {
        store.clearAddressedSurface();
        return;
      }
      store.setActivePanel("map");
      store.setAddressedSurface(documentId, surfaceIdFor(documentId, "map"));
      return;
    }
    const pane = paneFor(layout, layout.activePaneId);
    if (pane === null) return;
    store.setActivePanel(pane.panel);
    if (pane.documentId === null) {
      store.clearAddressedSurface();
      return;
    }
    store.setAddressedSurface(
      pane.documentId,
      surfaceIdFor(
        pane.documentId,
        pane.panel,
        surfaceVariantFor(layout, pane.id, pane.documentId),
      ),
    );
  }, [layout, snapshot.activeDocumentId, store]);

  const activeView = activePane(layout).view;

  useEffect(() => {
    onActiveView(activeView);
  }, [activeView, onActiveView]);

  return {
    layout,
    openDocumentIds,
    mounts,
    applyPaneContext,
    changeView,
    split,
    closePane: closePaneAction,
    moveDocument,
    multifile,
    toggleSplit,
    activateDocument,
    activateMultifile,
    setHistoryMode,
    setRatio,
    activeView,
  };
}
