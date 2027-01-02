/**
 * Document-area pane layout (R7a).
 *
 * Pure renderer state for the publicly documented SnapGene 9 split window and
 * the multifile map summary. It owns no document: every pane names a document id
 * from the core workspace and a view id from `shell-state`. Surfaces are mounted
 * from that state, so the layout can be reduced and unit-tested without a DOM,
 * an authority or OVE.
 *
 * The layout is memory-only. The project/recovery container carries documents,
 * History and revisions, not window chrome, and this slice does not change the
 * format or add an IPC channel for it.
 */
import { panelForView, type ViewId } from "./shell-state";

/** A document surface is the map or sequence rendering of one document. */
export type DocumentPanel = "map" | "sequence";

/**
 * The second copy of the same document needs its own surface identity so the
 * core selection of each pane stays independent.
 */
export type SurfaceVariant = "primary" | "secondary";

export type PaneId = "primary" | "secondary";

/**
 * History renders as the sortable table by default; `graph` is the graphical
 * cloning-event chain. The mode belongs to one pane, not the shell, so a split
 * window can show the table on one side and the graph on the other.
 */
export type HistoryDisplayMode = "table" | "graph";

export const DEFAULT_HISTORY_DISPLAY_MODE: HistoryDisplayMode = "table";

/** `side-by-side` splits left/right; `top-and-bottom` splits up/down. */
export type SplitOrientation = "side-by-side" | "top-and-bottom";

export interface PaneState {
  readonly id: PaneId;
  readonly documentId: string | null;
  readonly view: ViewId;
  /** Last map/sequence view, used to address shell gestures while a table shows. */
  readonly panel: DocumentPanel;
  /** Table or graphical History for this pane. */
  readonly historyMode: HistoryDisplayMode;
}

export interface WorkspaceLayout {
  readonly panes: readonly PaneState[];
  readonly orientation: SplitOrientation;
  /** First pane size in percent of the split axis. */
  readonly ratio: number;
  readonly activePaneId: PaneId;
  readonly multifile: boolean;
}

export interface PaneMount {
  readonly documentId: string;
  readonly variant: SurfaceVariant;
  readonly visible: boolean;
}

export const MIN_PANE_RATIO = 20;
export const MAX_PANE_RATIO = 80;

export const INITIAL_LAYOUT: WorkspaceLayout = Object.freeze({
  panes: Object.freeze([
    Object.freeze({
      id: "primary" as const,
      documentId: null,
      view: "map" as const,
      panel: "map" as const,
      historyMode: DEFAULT_HISTORY_DISPLAY_MODE,
    }),
  ]),
  orientation: "side-by-side" as const,
  ratio: 50,
  activePaneId: "primary" as const,
  multifile: false,
});

/**
 * Stable surface id. The primary variant keeps the R3c-2 shape
 * (`<document>::<panel>`); only a duplicated document adds a suffix. A document
 * that moves between panes therefore keeps its surface identity and the core
 * selection recorded for it.
 */
export function surfaceIdFor(
  documentId: string,
  panel: DocumentPanel,
  variant: SurfaceVariant = "primary",
): string {
  const base = `${documentId}::${panel}`;
  return variant === "secondary" ? `${base}::secondary` : base;
}

/** Which variant a pane uses for a document: later panes get the second copy. */
export function surfaceVariantFor(
  layout: WorkspaceLayout,
  paneId: PaneId,
  documentId: string,
): SurfaceVariant {
  const index = layout.panes.findIndex((pane) => pane.id === paneId);
  const earlier = layout.panes
    .slice(0, Math.max(0, index))
    .some((pane) => pane.documentId === documentId);
  return earlier ? "secondary" : "primary";
}

export function paneFor(layout: WorkspaceLayout, paneId: PaneId): PaneState | null {
  return layout.panes.find((pane) => pane.id === paneId) ?? null;
}

export function activePane(layout: WorkspaceLayout): PaneState {
  const pane = paneFor(layout, layout.activePaneId);
  if (pane === null) throw new Error("The layout has no active pane");
  return pane;
}

function withPane(layout: WorkspaceLayout, next: PaneState): WorkspaceLayout {
  const index = layout.panes.findIndex((pane) => pane.id === next.id);
  if (index < 0) return layout;
  const panes = layout.panes.map((pane, at) => (at === index ? next : pane));
  return { ...layout, panes };
}

export function focusPane(layout: WorkspaceLayout, paneId: PaneId): WorkspaceLayout {
  if (layout.activePaneId === paneId || paneFor(layout, paneId) === null) return layout;
  return { ...layout, activePaneId: paneId };
}

export function setPaneDocument(
  layout: WorkspaceLayout,
  paneId: PaneId,
  documentId: string | null,
): WorkspaceLayout {
  const pane = paneFor(layout, paneId);
  if (pane === null || pane.documentId === documentId) return layout;
  return withPane(layout, { ...pane, documentId });
}

export function setPaneView(
  layout: WorkspaceLayout,
  paneId: PaneId,
  view: ViewId,
): WorkspaceLayout {
  const pane = paneFor(layout, paneId);
  if (pane === null) return layout;
  const panel = panelForView(view) ?? pane.panel;
  if (pane.view === view && pane.panel === panel) return layout;
  return withPane(layout, { ...pane, view, panel });
}

/** Set one pane's History display; other panes keep their own mode. */
export function setPaneHistoryMode(
  layout: WorkspaceLayout,
  paneId: PaneId,
  mode: HistoryDisplayMode,
): WorkspaceLayout {
  const pane = paneFor(layout, paneId);
  if (pane === null || pane.historyMode === mode) return layout;
  return withPane(layout, { ...pane, historyMode: mode });
}

export function setOrientation(
  layout: WorkspaceLayout,
  orientation: SplitOrientation,
): WorkspaceLayout {
  if (layout.orientation === orientation) return layout;
  return { ...layout, orientation };
}

export function setRatio(layout: WorkspaceLayout, ratio: number): WorkspaceLayout {
  const clamped = Math.min(MAX_PANE_RATIO, Math.max(MIN_PANE_RATIO, Math.round(ratio)));
  if (clamped === layout.ratio) return layout;
  return { ...layout, ratio: clamped };
}

/**
 * Split a document area into two panes. The second pane shows the next open
 * document when one exists; with a single open document it shows the same
 * document, which is the documented "same sequence in two synchronized panes"
 * behaviour. Splitting without a document is a no-op. The new pane starts in
 * the default table History mode; each pane then owns its own mode.
 */
export function splitPane(
  layout: WorkspaceLayout,
  orientation: SplitOrientation,
  openDocumentIds: readonly string[],
): WorkspaceLayout {
  const primary = layout.panes[0];
  if (primary === undefined || primary.documentId === null) return layout;
  if (layout.panes.length === 2) {
    return { ...setOrientation(layout, orientation), multifile: false };
  }
  const second =
    openDocumentIds.find((documentId) => documentId !== primary.documentId) ?? primary.documentId;
  const secondary: PaneState = {
    id: "secondary",
    documentId: second,
    view: primary.view,
    panel: primary.panel,
    historyMode: DEFAULT_HISTORY_DISPLAY_MODE,
  };
  return {
    ...layout,
    orientation,
    panes: [primary, secondary],
    multifile: false,
  };
}

/** Collapse to one pane that keeps the other pane's document and view. */
export function closePane(layout: WorkspaceLayout, paneId: PaneId): WorkspaceLayout {
  if (layout.panes.length < 2) return layout;
  if (paneFor(layout, paneId) === null) return layout;
  const remaining = layout.panes.find((pane) => pane.id !== paneId);
  if (remaining === undefined) return layout;
  const pane: PaneState = { ...remaining, id: "primary" };
  return { ...layout, panes: [pane], activePaneId: "primary" };
}

/**
 * Move a document surface to the other pane. The two panes exchange documents
 * and views, which is the smallest move that keeps both panes occupied and the
 * document open. Moving the same document into both panes is a no-op; the
 * duplicated split already shows it twice.
 */
export function moveToOtherPane(layout: WorkspaceLayout): WorkspaceLayout {
  if (layout.panes.length !== 2) return layout;
  const first = layout.panes[0];
  const second = layout.panes[1];
  if (first === undefined || second === undefined) return layout;
  if (
    first.documentId === null ||
    second.documentId === null ||
    first.documentId === second.documentId
  ) {
    return layout;
  }
  const panes: readonly PaneState[] = [
    { ...first, documentId: second.documentId, view: second.view, panel: second.panel },
    { ...second, documentId: first.documentId, view: first.view, panel: first.panel },
  ];
  return { ...layout, panes, activePaneId: "secondary", multifile: false };
}

export function toggleMultifile(layout: WorkspaceLayout): WorkspaceLayout {
  return { ...layout, multifile: !layout.multifile };
}

export function setMultifile(layout: WorkspaceLayout, multifile: boolean): WorkspaceLayout {
  return layout.multifile === multifile ? layout : { ...layout, multifile };
}

/**
 * Repair the layout after documents open, close or the workspace activates a
 * different document. A pane whose document is gone takes the new active
 * document (or the first open one); the active pane always shows the active
 * document so shell gestures and the inspector agree with the visible pane.
 */
export function reconcileLayout(
  layout: WorkspaceLayout,
  openDocumentIds: readonly string[],
  activeDocumentId: string | null,
): WorkspaceLayout {
  const open = new Set(openDocumentIds);
  const fallback =
    activeDocumentId !== null && open.has(activeDocumentId)
      ? activeDocumentId
      : (openDocumentIds[0] ?? null);
  let changed = false;
  const panes = layout.panes.map((pane): PaneState => {
    const documentId =
      pane.documentId !== null && open.has(pane.documentId) ? pane.documentId : fallback;
    if (documentId !== pane.documentId) {
      changed = true;
      return { ...pane, documentId };
    }
    return pane;
  });
  const activeIndex = panes.findIndex((pane) => pane.id === layout.activePaneId);
  if (activeIndex >= 0 && fallback !== null) {
    const pane = panes[activeIndex];
    if (pane !== undefined && pane.documentId !== fallback) {
      panes[activeIndex] = { ...pane, documentId: fallback };
      changed = true;
    }
  }
  return changed ? { ...layout, panes } : layout;
}

/**
 * Documents each pane mounts. A pane keeps the surfaces of documents that no
 * pane shows, so switching document tabs retains that document's OVE view; a
 * document shown by both panes mounts twice with distinct surface variants.
 */
export function paneMounts(
  layout: WorkspaceLayout,
  openDocumentIds: readonly string[],
): ReadonlyMap<PaneId, readonly PaneMount[]> {
  const mounts = new Map<PaneId, readonly PaneMount[]>();
  const primary = layout.panes[0];
  if (primary === undefined) return mounts;
  const secondary = layout.panes[1];
  if (secondary === undefined) {
    mounts.set(
      primary.id,
      openDocumentIds.map((documentId) => ({
        documentId,
        variant: "primary" as const,
        visible: documentId === primary.documentId,
      })),
    );
    return mounts;
  }
  const open = new Set(openDocumentIds);
  const secondaryDocumentId =
    secondary.documentId !== null && open.has(secondary.documentId) ? secondary.documentId : null;
  const duplicate = primary.documentId !== null && primary.documentId === secondaryDocumentId;
  const primaryIds = openDocumentIds.filter(
    (documentId) => duplicate || documentId !== secondaryDocumentId,
  );
  mounts.set(
    primary.id,
    primaryIds.map((documentId) => ({
      documentId,
      variant: "primary" as const,
      visible: documentId === primary.documentId,
    })),
  );
  mounts.set(
    secondary.id,
    secondaryDocumentId === null
      ? []
      : [
          {
            documentId: secondaryDocumentId,
            variant: duplicate ? ("secondary" as const) : ("primary" as const),
            visible: true,
          },
        ],
  );
  return mounts;
}

/**
 * Ctrl+/ (Cmd+/ on macOS) is the documented Split Window shortcut. It is a
 * toggle: a second press collapses the split to the active document's pane.
 */
export function isSplitShortcut(
  key: string,
  ctrlKey: boolean,
  metaKey: boolean,
  altKey: boolean,
  shiftKey = false,
): boolean {
  return !altKey && !shiftKey && (ctrlKey || metaKey) && key === "/";
}
