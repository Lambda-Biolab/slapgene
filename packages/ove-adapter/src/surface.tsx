/**
 * Direct React mount for the pinned OVE fork, wired to the single core
 * authority.
 *
 * The adapter imports OVE's React modules directly. It never imports
 * ``createVectorEditor`` or the external-authority namespace, so no
 * ``window.createVectorEditor``, UMD host or QWebChannel contract exists in this
 * path (audit §7 rule 5/6).
 *
 * One mount owns one Redux store and one ``editorName``; every mount of the
 * same document shares one ``DocumentSession`` and therefore one
 * ``DocumentAuthority``. The store is composed with the command-sink middleware
 * at the head of the chain, so raw, thunk-nested and middleware-internal
 * document dispatches are all translated into core commands or refused.
 */
import type { DocumentOperation, MoleculeDocument, TransactionResult } from "@slapgene/core";
import addAlignment from "@teselagen/ove/addAlignment.js";
import Editor from "@teselagen/ove/Editor/index.js";
import { showDialog } from "@teselagen/ove/GlobalDialogUtils.js";
import { actions as oveActions } from "@teselagen/ove/redux/index.js";
import updateEditor from "@teselagen/ove/updateEditor.js";
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import type { OveAlignmentRun } from "./alignment.js";
import { SurfaceDisposedError, createProjectionStore, type OveStore } from "./authority-policy.js";
import { OveCommandSink } from "./command-sink.js";
import { DocumentSession } from "./document-session.js";
import {
  mergeSelectionLayers,
  sanitizeHighlightLayers,
  type OveHighlightLayer,
} from "./highlight-layers.js";
import { createAuthorityStore } from "./ove-store.js";
import {
  preservePanelsWithSelectionLayers,
  replacePanelPreservingOthers,
  type OvePanelEntry,
} from "./panel-layers.js";
import { oveAnnotationIds, toOveEditorName } from "./store.js";
import { registerSurfaceStore } from "./testing.js";
import {
  OveConversionError,
  projectSelection,
  selectionFromOve,
  type AdapterSelection,
  type OveInclusiveRange,
  type OveSelectionProjection,
} from "./coordinates.js";
import {
  AdapterDocumentError,
  projectDocument,
  projectedAnnotationIds,
  type AdapterDiagnostic,
  type OveSequenceData,
} from "./projection.js";
import { selectionRangeLabel, selectionReadout, type CoreSelectionReadout } from "./readout.js";
import { attachSequenceOverlay } from "./sequence-overlay.js";
import { applyCircularAxisLabelDeclutter } from "./axis-label-declutter.js";
import {
  DEFAULT_MAP_DISPLAY,
  DEFAULT_MAP_ENZYMES,
  DEFAULT_VIEW_OPTIONS,
  centeredScrollLeft,
  enzymeFilterOptions,
  mapPanelForOrientation,
  panelGeometry,
  type MapDisplayOptions,
  type MapOrientation,
  type OvePanel,
  type PanelGeometryConfig,
  type ViewOptions,
} from "./view-config.js";

export type { OvePanel } from "./view-config.js";

const PANEL_CONFIG: Readonly<Record<OvePanel, { readonly id: string; readonly name: string }>> = {
  circular: { id: "circular", name: "Map" },
  sequence: { id: "sequence", name: "Sequence" },
  rail: { id: "rail", name: "Linear" },
};

/**
 * The residue range a sequence panel currently shows, in core coordinates.
 *
 * Half-open, like every core span. The row view is a multi-row scroll list, so
 * a pixel heuristic cannot name the range; the adapter reads the fork's own
 * rendered row numbers and its bases-per-row instead.
 */
export interface VisibleResidueRange {
  readonly start: number;
  readonly end: number;
}

/** The fork's row-view margin and default character width (`constants/rowviewContants`). */
const ROW_VIEW_MARGIN_WIDTH = 50;
const ROW_VIEW_CHAR_WIDTH = 9;

/**
 * Bases per row from the fork's rendered sequence text.
 *
 * A full row's `<text>` content is exactly its residue count; the widest
 * rendered row is the row width even when the last row is partial. At a zoom
 * where the fork hides base text (< 7 px per character) the fallback repeats
 * the fork's own width calculation with its default 9 px character.
 */
function rowBases(rows: readonly HTMLElement[], rowView: HTMLElement): number {
  const widths = rows.map((row) => {
    const text = row.querySelector<SVGTextElement>(".rowViewTextContainer text");
    return text?.textContent?.length ?? 0;
  });
  const fromText = Math.max(0, ...widths);
  if (fromText > 0) return fromText;
  return Math.floor((rowView.clientWidth - ROW_VIEW_MARGIN_WIDTH) / ROW_VIEW_CHAR_WIDTH);
}

/** The rows currently intersecting the row view's own scroll box, in order. */
function visibleRows(rowView: HTMLElement): readonly HTMLElement[] {
  const bounds = rowView.getBoundingClientRect();
  return Array.from(rowView.querySelectorAll<HTMLElement>("[data-row-number]")).filter((row) => {
    const rect = row.getBoundingClientRect();
    return rect.bottom > bounds.top && rect.top < bounds.bottom;
  });
}

/**
 * The residue range shown by one sequence row view, or null before the fork
 * has rendered a row. Overscan rows outside the scroll box are excluded.
 */
function readVisibleRange(rowView: HTMLElement, length: number): VisibleResidueRange | null {
  const rows = visibleRows(rowView);
  if (rows.length === 0) return null;
  const bases = rowBases(rows, rowView);
  if (bases <= 0) return null;
  const first = Number(rows[0]?.dataset["rowNumber"] ?? "NaN");
  const last = Number(rows[rows.length - 1]?.dataset["rowNumber"] ?? "NaN");
  if (!Number.isFinite(first) || !Number.isFinite(last)) return null;
  return { start: first * bases, end: Math.min((last + 1) * bases, length) };
}

/**
 * Follow one sequence surface's visible range.
 *
 * React commits and virtualizes the row view after `mountOveSurface` returns,
 * and ReactList can replace its row nodes, so every report re-queries the
 * current `.veRowView` instead of holding the first one. A capture-phase scroll
 * listener, a host resize observer, a host mutation observer and a light poll
 * all converge on the same read; nothing here writes the document or the OVE
 * store.
 */
function watchSequenceRange(
  host: HTMLElement,
  length: () => number,
  onRange: (range: VisibleResidueRange | null) => void,
): () => void {
  const notify = (): void => {
    const rowView = host.querySelector<HTMLElement>(".veRowView");
    onRange(rowView === null ? null : readVisibleRange(rowView, length()));
  };
  host.addEventListener("scroll", notify, true);
  const resize = new ResizeObserver(notify);
  resize.observe(host);
  // Reason: ReactList reuses and rewrites its row nodes while scrolling, so a
  // childList-only observer misses the virtualization update that follows a
  // scroll event.
  const mutation = new MutationObserver(notify);
  mutation.observe(host, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-row-number"],
    characterData: true,
  });
  const poll = window.setInterval(notify, 250);
  notify();
  return (): void => {
    window.clearInterval(poll);
    host.removeEventListener("scroll", notify, true);
    resize.disconnect();
    mutation.disconnect();
  };
}

/**
 * Everything one editor mount needs. The session is the only document source;
 * the adapter owns projection, the store and the command sink.
 */
export interface MountOptions {
  readonly session: DocumentSession;
  readonly documentId: string;
  readonly surfaceId: string;
  readonly panel: OvePanel;
  /** The Display menu's check state; absent means `DEFAULT_MAP_DISPLAY`. */
  readonly display?: MapDisplayOptions;
  /**
   * Restriction enzymes to draw. The shell's selection replaces the adapter
   * default so the map labels, the Enzymes view and the digest agree.
   */
  readonly mapEnzymes?: readonly string[];
  /**
   * The persisted view toggles. Absent means the adapter's documented default;
   * the mount applies them as OVE props, never by hiding rendered nodes.
   */
  readonly viewOptions?: ViewOptions;
  /**
   * Edit gestures for the projected annotation the host clicked. The shell owns
   * the dialog; OVE's own `AddOrEditFeatureDialog` is never mounted because it
   * has no colour field and no qualifier table.
   */
  readonly onEditFeature?: (annotationId: string) => void;
  readonly onEditPrimer?: (annotationId: string) => void;
  /**
   * Persistent highlight layers the shell already holds, e.g. History Colors
   * for the selected event. They merge with the document selection and later
   * changes arrive through `setHighlightLayers`.
   */
  readonly highlightLayers?: readonly OveHighlightLayer[];
  /**
   * A sequence panel reports the residue range it shows whenever the row view
   * scrolls, resizes or re-renders. Other panels never call it.
   */
  readonly onVisibleRangeChange?: (range: VisibleResidueRange | null) => void;
  /**
   * Shell commands the context menus may reach. An absent command keeps its
   * item out of the menu instead of rendering an item that cannot run.
   */
  readonly commands?: SurfaceCommands;
  readonly onDiagnostic?: (diagnostic: AdapterDiagnostic) => void;
}

/** Shell commands a context menu can invoke without owning any OVE state. */
export interface SurfaceCommands {
  readonly selectAll?: () => void;
  readonly addFeature?: () => void;
  readonly addPrimer?: () => void;
  readonly deleteFeature?: (annotationId: string) => void;
  readonly deletePrimer?: (annotationId: string) => void;
}

export interface SurfaceState {
  readonly documentId: string;
  readonly surfaceId: string;
  readonly editorName: string;
  readonly panel: OvePanel;
  /** Core biological revision, never a local OVE counter. */
  readonly revision: number;
  readonly featureIds: readonly string[];
  readonly primerIds: readonly string[];
  readonly translationIds: readonly string[];
  /** OVE view selection, converted back to the adapter's typed value. */
  readonly selection: AdapterSelection | null;
  /** Core-owned selection for this document and surface. */
  readonly coreSelection: {
    readonly spans: readonly {
      readonly kind: "range" | "caret";
      readonly start: number;
      readonly end: number;
    }[];
    readonly caret: number | null;
  };
  /** Status read-out derived from `coreSelection`, never from OVE state. */
  readonly readout: CoreSelectionReadout;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** Number of History events, or null when the document has no History graph. */
  readonly historyEvents: number | null;
  readonly blockedMutations: readonly string[];
}

export interface OveSurfaceHandle {
  readonly documentId: string;
  readonly surfaceId: string;
  readonly editorName: string;
  /** Re-render the authoritative snapshot through the validated projection. */
  project(): void;
  submitCommand(command: unknown): TransactionResult;
  submitOperation(operation: DocumentOperation): TransactionResult;
  undo(): TransactionResult;
  redo(): TransactionResult;
  setViewSelection(selection: AdapterSelection | null): void;
  /**
   * Bring the current document selection back into the field of view. Called
   * when a hidden surface is shown again (the shell keeps Map and Sequence
   * mounted), so a rail that was zoomed or panned while hidden still opens on
   * the selected region.
   */
  revealSelection(): void;
  /** Switch this surface's visible panel in place, keeping OVE view state. */
  setPanel(panel: OvePanel): void;
  /**
   * Open OVE's own alignment view on this editor for an already-built run.
   *
   * The run is projected by `alignmentRunFromTrace`; nothing here aligns. The
   * tab is a view: it creates no document, revision, History entry or save.
   */
  showAlignment(run: OveAlignmentRun): void;
  /**
   * Draw a map as a circle or as LinearView. The choice applies only to a map
   * surface and keeps the selection layers, zoom and scroll.
   */
  setMapOrientation(orientation: MapOrientation): void;
  /** Apply the Display menu's check state without remounting the editor. */
  setDisplayOptions(display: MapDisplayOptions): void;

  /** Draw exactly this enzyme selection; an empty list draws no cut labels. */
  setMapEnzymes(names: readonly string[]): void;
  /** Apply the persisted view toggles without remounting the editor. */
  setViewOptions(options: ViewOptions): void;
  /**
   * Draw persistent highlight spans (History Colors) in the selection channel.
   *
   * The layers merge with, never replace, the document selection, and they
   * survive a panel switch, zoom and scroll. This is view state only: it issues
   * no command and cannot change a revision, History or saved bytes.
   */
  setHighlightLayers(layers: readonly OveHighlightLayer[]): void;
  /** The residue range this sequence panel shows, or null for another panel. */
  visibleRange(): VisibleResidueRange | null;
  getState(): SurfaceState;
  unmount(): void;
}

interface OveEditorState {
  readonly sequenceData?: {
    readonly features?: unknown;
    readonly primers?: unknown;
    readonly translations?: unknown;
  };
  readonly selectionLayer?: { readonly start: number; readonly end: number };
  readonly caretPosition?: number;
}

interface EditorAnnotationIds {
  readonly featureIds: readonly string[];
  readonly primerIds: readonly string[];
  readonly translationIds: readonly string[];
}

function editorAnnotationIds(
  editorState: OveEditorState | undefined,
  fallback: EditorAnnotationIds,
): EditorAnnotationIds {
  return {
    featureIds: oveAnnotationIds(editorState?.sequenceData?.features) ?? fallback.featureIds,
    primerIds: oveAnnotationIds(editorState?.sequenceData?.primers) ?? fallback.primerIds,
    translationIds:
      oveAnnotationIds(editorState?.sequenceData?.translations) ?? fallback.translationIds,
  };
}

function editorSelection(
  editorState: OveEditorState | undefined,
  document: MoleculeDocument,
  onConversionError: (error: OveConversionError) => void,
): AdapterSelection | null {
  const selectionLayer = editorState?.selectionLayer;
  const caretPosition = editorState?.caretPosition;
  if (selectionLayer === undefined || selectionLayer === null) {
    return null;
  }
  if (typeof caretPosition !== "number") {
    return null;
  }
  try {
    return selectionFromOve(
      { selectionLayer, caretPosition },
      document.residues.length,
      document.topology,
    );
  } catch (error) {
    if (error instanceof OveConversionError) {
      onConversionError(error);
      return null;
    }
    throw error;
  }
}

function leftmostLayer(linear: HTMLElement): HTMLElement | null {
  const [first, ...rest] = Array.from(
    linear.querySelectorAll<HTMLElement>(".veRowViewSelectionLayer, .veRowViewCaret"),
  );
  if (first === undefined) {
    return null;
  }
  let leftmost = first;
  let left = first.getBoundingClientRect().left;
  for (const candidate of rest) {
    const candidateLeft = candidate.getBoundingClientRect().left;
    if (candidateLeft < left) {
      left = candidateLeft;
      leftmost = candidate;
    }
  }
  return leftmost;
}

function assertMountInput(options: MountOptions): void {
  if (!(options.session instanceof DocumentSession)) {
    throw new Error("A mount requires a DocumentSession");
  }
  if (options.session.documentId !== options.documentId) {
    throw new Error(
      `Mount documentId ${options.documentId} does not match session identity ${options.session.documentId}`,
    );
  }
  if (!options.surfaceId.trim()) {
    throw new Error("A mount requires a non-empty surfaceId");
  }
  if (!Object.hasOwn(PANEL_CONFIG, options.panel)) {
    throw new Error(`Unknown OVE panel ${String(options.panel)}`);
  }
}

/**
 * The compact pill text over a selection: the range and its base count.
 *
 * The status bar keeps the fuller readout (GC and Tm), but the pill sits on the
 * drawing and must stay short like SnapGene's `start..end = N bp` label. The
 * shared readout owns the range formatting, so this only drops the trailing
 * GC/Tm detail rather than re-deriving the span.
 */
function selectionPillLabel(selection: AdapterSelection | null): string | null {
  if (selection === null || selection.kind === "caret") return null;
  return selectionRangeLabel(selection.spans);
}

/**
 * Mount the actual OVE Editor React component into ``host``.
 *
 * The returned handle owns the store, the React root and the session binding.
 * Call ``unmount`` exactly once; it removes the tree and drops every reference.
 */
export function mountOveSurface(host: HTMLElement, options: MountOptions): OveSurfaceHandle {
  assertMountInput(options);
  const { session, documentId, surfaceId, panel } = options;
  const editorName = toOveEditorName(documentId, surfaceId);
  const diagnostics: AdapterDiagnostic[] = [];
  const report = (diagnostic: AdapterDiagnostic): void => {
    diagnostics.push(diagnostic);
    options.onDiagnostic?.(diagnostic);
  };

  const initialDocument = session.document();
  const initialProjection = projectDocument(
    initialDocument,
    {
      surfaceId,
      selectedPrimerId: session.selectedPrimer(),
    },
    session.projectionSnapshotForCurrentDocument(),
  );
  for (const diagnostic of initialProjection.diagnostics) {
    report(diagnostic);
  }

  const blocked: string[] = [];
  let sink: OveCommandSink | null = null;
  const store: OveStore = createAuthorityStore({
    documentId,
    surfaceId,
    editorName,
    // Reason: a base selection or caret set by a gesture replaces the primer
    // the view was emphasising; the projection writes never reach this hook.
    onUserSelection: (): void => {
      if (session.selectedPrimer() !== null) session.selectPrimer(null);
    },
    getSink: (): OveCommandSink => {
      if (sink === null) {
        throw new Error("The command sink is not attached yet");
      }
      return sink;
    },
  });
  const projectionStore = createProjectionStore(store);

  let currentSequenceData: OveSequenceData = initialProjection.sequenceData;
  let unmounted = false;

  const render = (document: MoleculeDocument): void => {
    if (document.documentId !== documentId) {
      report({
        code: "adapter.document-identity-mismatch",
        severity: "error",
        message: `Surface ${surfaceId} belongs to ${documentId}, received ${document.documentId}`,
        documentId,
        surfaceId,
      });
      return;
    }
    try {
      const projected = projectDocument(
        document,
        {
          surfaceId,
          selectedPrimerId: session.selectedPrimer(),
        },
        session.projectionSnapshotForCurrentDocument(),
      );
      for (const diagnostic of projected.diagnostics) {
        report(diagnostic);
      }
      currentSequenceData = projected.sequenceData;
      updateEditor(projectionStore, editorName, { sequenceData: projected.sequenceData });
    } catch (error) {
      if (error instanceof AdapterDocumentError) {
        report({
          code: "adapter.projection-failed",
          severity: "error",
          message: error.message,
          documentId,
          surfaceId,
          path: "$.document",
        });
        return;
      }
      throw error;
    }
  };

  sink = new OveCommandSink({ session, surfaceId, report, blocked });

  let currentPanel: OvePanel = panel;
  /**
   * The enzymes the map may draw. The shell's selection replaces the adapter
   * default, and an empty selection draws nothing: OVE's own selector treats an
   * empty filter as "every enzyme", so the cut-site layers are switched off
   * instead of letting the default back in.
   */
  let selectedEnzymes: readonly string[] = options.mapEnzymes ?? DEFAULT_MAP_ENZYMES;

  /**
   * The view toggles the shell persisted. The mount applies the value it is
   * given and later changes reach the live surface through `setViewOptions`.
   */
  let viewOptions: ViewOptions = options.viewOptions ?? DEFAULT_VIEW_OPTIONS;

  /**
   * The Display menu's check state. It is a view configuration like the
   * persisted toggles and reaches the editor as OVE props only.
   */
  let displayOptions: MapDisplayOptions = options.display ?? DEFAULT_MAP_DISPLAY;

  /**
   * The selection layers the last projection handed to the active panel.
   * A panel switch replaces the map's entry, so the layers travel with the new
   * entry instead of being dropped by it (the G15a `setPanel` lesson).
   */
  let additionalSelectionLayers: readonly OveInclusiveRange[] = [];

  /**
   * Persistent History Colors layers. They are not a selection: they are merged
   * after it on every panel update, so neither can erase the other.
   */
  let highlightLayers: readonly OveHighlightLayer[] = sanitizeHighlightLayers(
    options.highlightLayers ?? [],
    initialDocument.residues.length,
  );

  /** Selection first, then the highlight: a highlight never hides a selection. */
  const combinedSelectionLayers = (): readonly OveInclusiveRange[] =>
    mergeSelectionLayers(additionalSelectionLayers, highlightLayers);

  /**
   * The last selection the shell applied to this surface. A panel switch has to
   * re-apply it after the new panel mounts so OVE's own scroll-to-selection
   * path runs; the layers alone are not enough because clearing the view on a
   * panel change would leave only the extra ranges. The value is view state:
   * it is never written back as a document edit.
   */
  let lastAdapterSelection: AdapterSelection | null = null;

  /** Cut-site layers follow the selection; an empty selection draws none. */
  const cutsiteVisibility = (geometry: PanelGeometryConfig): Readonly<Record<string, boolean>> => {
    const visible = selectedEnzymes.length > 0;
    return {
      cutsites: visible && geometry.annotationVisibility["cutsites"] === true,
      cutsitesInSequence: visible && geometry.annotationVisibility["cutsitesInSequence"] === true,
    };
  };

  /** One panel entry with the adapter-owned geometry profile and selection layers. */
  const panelEntry = (nextPanel: OvePanel, geometry: PanelGeometryConfig): OvePanelEntry => {
    const layers = combinedSelectionLayers();
    return {
      ...PANEL_CONFIG[nextPanel],
      active: true,
      canClose: false,
      ...geometry.panelProps,
      // Reason: every interactive panel keeps its full external label row;
      // the shell CSS hides the duplicate in-arrow copy where it applies, so
      // rail and sequence views each draw one readable identity per feature.
      RowItemProps: { onlyShowLabelsThatDoNotFit: false },
      ...(layers.length === 0 ? {} : { additionalSelectionLayers: layers }),
    };
  };

  /** One panel's OVE configuration, including the adapter-owned geometry profile. */
  const panelConfiguration = (nextPanel: OvePanel): Record<string, unknown> => {
    const geometry = panelGeometry(nextPanel, viewOptions, displayOptions);
    return {
      panelsShown: [[panelEntry(nextPanel, geometry)]],
      annotationVisibility: { ...geometry.annotationVisibility, ...cutsiteVisibility(geometry) },
      annotationLabelVisibility: geometry.annotationLabelVisibility,
      ...geometry.editorProps,
    };
  };

  updateEditor(projectionStore, editorName, {
    sequenceData: initialProjection.sequenceData,
    readOnly: false,
    ...panelConfiguration(panel),
  });
  /**
   * Send the merged layer list to the active panel.
   *
   * The fork's `selectionLayer` slice stores one inclusive pair, but its
   * CircularView and RowItem render `additionalSelectionLayers` as complete
   * selection layers, and the Editor forwards the active panel's props to the
   * panel. The adapter attaches the layers to its own panel entry on every
   * selection or highlight change.
   *
   * `PANELS_SHOWN_UPDATE` replaces the whole list, so the update is applied to
   * the live list: a map-only editor behaves exactly as before, while an
   * editor that also holds a tab this mount did not open (the alignment tab
   * from `showAlignment`) keeps that tab and its active flag. Rebuilding the
   * group from the current panel alone would close the alignment on the next
   * selection change.
   */
  const readPanelsShown = (): readonly (readonly OvePanelEntry[])[] | null => {
    const state = store.getState() as {
      readonly VectorEditor?: Readonly<
        Record<string, { readonly panelsShown?: readonly (readonly OvePanelEntry[])[] }>
      >;
    };
    const groups = state.VectorEditor?.[editorName]?.panelsShown;
    return Array.isArray(groups) ? groups : null;
  };

  const dispatchPanelLayers = (layers: readonly OveInclusiveRange[]): void => {
    const updatePanels = oveActions["panelsShownUpdate"];
    if (updatePanels === undefined) return;
    const existing = readPanelsShown();
    const preserved =
      existing === null
        ? null
        : preservePanelsWithSelectionLayers(existing, PANEL_CONFIG[currentPanel].id, layers);
    const geometry = panelGeometry(currentPanel, viewOptions, displayOptions);
    const groups = preserved ?? [
      [
        {
          ...PANEL_CONFIG[currentPanel],
          active: true,
          canClose: false,
          ...geometry.panelProps,
          additionalSelectionLayers: layers,
        },
      ],
    ];
    projectionStore.dispatch(updatePanels(groups, { editorName }));
  };

  const applyAdditionalSelectionLayers = (layers: readonly OveInclusiveRange[]): void => {
    additionalSelectionLayers = layers;
    dispatchPanelLayers(combinedSelectionLayers());
  };

  /**
   * Replace the persistent highlight layers, keeping the document selection.
   *
   * Called by the shell's History selection: the layers are sanitised against
   * the current molecule so a stale or wrapped value cannot draw outside it.
   */
  const applyHighlightLayers = (layers: readonly OveHighlightLayer[]): void => {
    highlightLayers = sanitizeHighlightLayers(layers, session.document().residues.length);
    dispatchPanelLayers(combinedSelectionLayers());
  };

  /**
   * Draw one already-projected selection on a target store.
   *
   * `setViewSelection` uses the raw store so an OVE-originated gesture still
   * mirrors into core; a panel switch or a remount reuses the projection store
   * because the value is already core's and must not be re-submitted. A joined
   * selection keeps its primary span in the one pair the fork holds and its
   * other spans in the panel's additional layers.
   */
  const dispatchSelectionProjection = (
    projected: OveSelectionProjection,
    target: OveStore,
  ): void => {
    if (projected.additionalSelectionLayers.length > 0) {
      target.dispatch({
        type: "SELECTION_LAYER_UPDATE",
        payload: projected.selectionLayer,
        meta: { editorName },
      });
      target.dispatch({
        type: "CARET_POSITION_CLEAR",
        payload: undefined,
        meta: { editorName },
      });
      return;
    }
    if (projected.caretPosition >= 0) {
      target.dispatch({
        type: "CARET_POSITION_UPDATE",
        payload: projected.caretPosition,
        meta: { editorName },
      });
      return;
    }
    if (projected.selectionLayer.start >= 0 && projected.selectionLayer.end >= 0) {
      target.dispatch({
        type: "SELECTION_LAYER_UPDATE",
        payload: projected.selectionLayer,
        meta: { editorName },
      });
      return;
    }
    target.dispatch({
      type: "SELECTION_LAYER_CLEAR",
      payload: undefined,
      meta: { editorName },
    });
    target.dispatch({
      type: "CARET_POSITION_CLEAR",
      payload: undefined,
      meta: { editorName },
    });
  };

  const applyMapEnzymes = (names: readonly string[]): void => {
    selectedEnzymes = names;
    const filterEnzymes = oveActions["filteredRestrictionEnzymesUpdate"];
    if (filterEnzymes !== undefined) {
      store.dispatch(filterEnzymes(enzymeFilterOptions(names), { editorName }));
    }
    const geometry = panelGeometry(currentPanel, viewOptions, displayOptions);
    updateEditor(projectionStore, editorName, {
      annotationVisibility: { ...geometry.annotationVisibility, ...cutsiteVisibility(geometry) },
    });
  };
  applyMapEnzymes(selectedEnzymes);

  interface OveAnnotationGesture {
    readonly annotation?: { readonly id?: unknown };
    /** The native gesture; a consumed annotation click must stop bubbling. */
    readonly event?: {
      readonly target?: Element | null;
      readonly stopPropagation?: () => void;
    };
  }

  interface OveCutsiteGesture {
    readonly annotation?: {
      readonly name?: unknown;
      readonly restrictionEnzyme?: { readonly name?: unknown };
    };
  }

  interface AnnotationMenuItem {
    readonly text: string;
    readonly onClick: () => void;
  }

  /**
   * Hand a clicked annotation to the shell's editor.
   *
   * Returning true tells OVE the gesture was handled. With no handler the
   * gesture is still consumed: OVE's own annotation dialog is deliberately not
   * a fallback (it would overwrite the colour from its type map and expose
   * key/value notes instead of our qualifier table), and a mount without an
   * editor has nowhere honest to send the click.
   */
  const editAnnotation = (
    handler: ((annotationId: string) => void) | undefined,
    input: OveAnnotationGesture,
  ): boolean => {
    const id = input.annotation?.id;
    if (typeof id === "string" && handler !== undefined) handler(id);
    return true;
  };

  /** The shell commands a context menu may reach, if the host supplies them. */
  const commands = options.commands ?? {};

  /**
   * The feature menu, replacing OVE's.
   *
   * OVE's menu offers copy, create-annotation, select-inverse, reverse
   * complement, complement and change case, and its Edit item opens OVE's own
   * annotation form. Sequence editing belongs to the shell's menus, and the
   * edit path is the same one the double-click uses, so a joined feature reaches
   * the shell's named refusal instead of a form that could flatten it.
   */
  const featureMenu = (input: OveAnnotationGesture): readonly AnnotationMenuItem[] => {
    const id = input.annotation?.id;
    if (typeof id !== "string") return [];
    const items: AnnotationMenuItem[] = [];
    if (options.onEditFeature !== undefined) {
      const edit = options.onEditFeature;
      items.push({ text: "Edit Feature…", onClick: () => edit(id) });
    }
    if (commands.deleteFeature !== undefined) {
      const remove = commands.deleteFeature;
      items.push({ text: "Delete Feature", onClick: () => remove(id) });
    }
    return items;
  };

  const primerMenu = (input: OveAnnotationGesture): readonly AnnotationMenuItem[] => {
    const id = input.annotation?.id;
    if (typeof id !== "string") return [];
    const items: AnnotationMenuItem[] = [];
    if (options.onEditPrimer !== undefined) {
      const edit = options.onEditPrimer;
      items.push({ text: "Edit Primer…", onClick: () => edit(id) });
    }
    if (commands.deletePrimer !== undefined) {
      const remove = commands.deletePrimer;
      items.push({ text: "Delete Primer", onClick: () => remove(id) });
    }
    return items;
  };

  /**
   * The background menu, replacing OVE's `Insert` / `Rotate To Caret Position` /
   * `Create` / `View Full Sequence Translations`.
   *
   * Only `Select All` is offered unconditionally: it is a real shell command.
   * Adding an annotation needs a range selection in this surface's own core
   * selection, which a plain background click clears, so those items appear
   * only when a range survives the click (a shift-modified right-click). OVE's
   * four items are gone because two bypass our dialogs, one has no backing
   * surface and rotate moves the origin in a way the shell does not present.
   */
  const backgroundMenu = (): readonly AnnotationMenuItem[] => {
    const items: AnnotationMenuItem[] = [];
    if (commands.selectAll !== undefined) {
      items.push({ text: "Select All", onClick: commands.selectAll });
    }
    const selection = session.selection(surfaceId);
    const hasRange = selection.spans.some((span) => span.kind === "range");
    if (hasRange && commands.addFeature !== undefined) {
      items.push({ text: "Add Feature…", onClick: commands.addFeature });
    }
    if (hasRange && commands.addPrimer !== undefined) {
      items.push({ text: "Add Primer…", onClick: commands.addPrimer });
    }
    return items;
  };

  // OVE's chrome is not mounted: the shell owns the menu bar, toolbar and
  // status bar, so the editor renders only its map/sequence panel. The list is
  // empty rather than filtered because every tool either duplicates shell
  // chrome (undo/redo, which would read OVE's own history and stay disabled
  // while core has history, and find/visibility) or owns file IO (save,
  // import, download) that belongs to the main process.
  const toolBarProps = { toolList: [], showMenuBar: false };
  /**
   * A primer click selects the primer, not the plasmid span it anneals to.
   *
   * OVE's default annotation click writes the annotation's range into the
   * selection, which paints the annealed template bases as the highlight. The
   * primer is the thing the user clicked, so the click marks it as selected and
   * is consumed; the range selection is never written. Copy then reads the
   * primer's own sequence, tail and mismatches included.
   */
  const clickOverrides = {
    primerClicked: (input: OveAnnotationGesture): boolean => {
      const id = input.annotation?.id;
      if (typeof id !== "string") return true;
      // Reason: the click bubbles to the row, whose handler would place a caret
      // and clear the primer just selected. OVE's own annotation handler stops
      // propagation and focuses the editor wrapper, which is what keeps the
      // shell's keyboard route (Copy on Ctrl+C) pointed at this surface; a
      // consuming override has to do both itself.
      const target = input.event?.target;
      if (target instanceof Element) {
        const wrapper = target.closest(".veVectorInteractionWrapper");
        if (wrapper instanceof HTMLElement) wrapper.focus();
      }
      input.event?.stopPropagation?.();
      session.selectPrimer(id);
      return true;
    },
  };

  const doubleClickOverrides = {
    featureDoubleClicked: (input: OveAnnotationGesture): boolean =>
      editAnnotation(options.onEditFeature, input),
    primerDoubleClicked: (input: OveAnnotationGesture): boolean =>
      editAnnotation(options.onEditPrimer, input),
  };
  // Every context menu is replaced rather than filtered: `enhanceRightClickAction`
  // passes the returned array straight to `showContextMenu`, and an empty array
  // suppresses the menu (its length check fails). The cut-site menu keeps OVE's
  // read-out, but it is wired here: OVE's own `viewCutsiteProperties` command
  // activates a Properties panel this mount does not render, so the visible item
  // would resolve to nothing. The dialog is the same `AdditionalCutsiteInfoDialog`
  // the label's double-click opens, over the same cut sites the labels draw.
  const rightClickOverrides = {
    featureRightClicked: (_items: unknown, input: OveAnnotationGesture): readonly unknown[] =>
      featureMenu(input),
    primerRightClicked: (_items: unknown, input: OveAnnotationGesture): readonly unknown[] =>
      primerMenu(input),
    cutsiteRightClicked: (_items: unknown, input: OveCutsiteGesture): readonly unknown[] => {
      const name =
        typeof input.annotation?.name === "string"
          ? input.annotation.name
          : input.annotation?.restrictionEnzyme?.name;
      if (typeof name !== "string" || name.length === 0) return [];
      return [
        {
          text: "View Cut Site Properties",
          onClick: () => {
            showDialog({
              dialogType: "AdditionalCutsiteInfoDialog",
              props: {
                editorName,
                dialogProps: { title: name },
                cutsiteOrGroupKey: name,
              },
            });
          },
        },
      ];
    },
    selectionLayerRightClicked: (): readonly unknown[] => [],
    // Translations are projected from core, but no shell surface edits them yet;
    // OVE's menu mixes a core-translated delete with copy, create-annotation and
    // sequence-transform items that belong to the shell's menus, so it is
    // suppressed rather than half-working. The gap is recorded in the docs.
    translationRightClicked: (): readonly unknown[] => [],
    backgroundRightClicked: (): readonly unknown[] => backgroundMenu(),
  };

  host.dataset["oveDocumentId"] = documentId;
  host.dataset["oveSurfaceId"] = surfaceId;
  host.dataset["ovePanel"] = panel;
  host.dataset["oveEditorName"] = editorName;

  const root: Root = createRoot(host);
  root.render(
    <Provider store={store}>
      <Editor
        editorName={editorName}
        readOnly={false}
        hideStatusBar
        minHeight={0}
        ToolBarProps={toolBarProps}
        clickOverrides={clickOverrides}
        doubleClickOverrides={doubleClickOverrides}
        rightClickOverrides={rightClickOverrides}
      />
    </Provider>,
  );
  const disposeAxisLabels = applyCircularAxisLabelDeclutter(host);

  // The overlay lives beside OVE's React root, inside the positioned surface,
  // so React's first render cannot clear it.
  const sequenceOverlay = attachSequenceOverlay(
    host,
    host.parentElement ?? host,
    () => session.document().residues.length,
  );

  // A sequence mount reports the row range its scroll box shows; the shell
  // draws that range on the mini map. Other panels never subscribe.
  const disposeVisibleRange =
    panel === "sequence" && options.onVisibleRangeChange !== undefined
      ? watchSequenceRange(
          host,
          () => session.document().residues.length,
          options.onVisibleRangeChange,
        )
      : (): void => undefined;

  const detach = session.attach({ surfaceId, render });

  const readEditorState = (): OveEditorState | undefined => {
    const state = store.getState() as {
      readonly VectorEditor?: Readonly<Record<string, OveEditorState>>;
    };
    return state.VectorEditor?.[editorName];
  };

  /**
   * Keep the pill on the selection OVE is drawing.
   *
   * A drag in the circular map updates OVE's own selection layer continuously,
   * but the fan-out skips the surface that originated the value, so no
   * `setViewSelection` call reaches this surface and its pill would stay hidden.
   * This subscription follows every selection action on the store, row or
   * circular, while a cross-surface write still updates it through
   * `setViewSelection`.
   */
  const updateSelectionPill = (): void => {
    if (unmounted) return;
    const document = session.document();
    const selection = editorSelection(readEditorState(), document, (error) => {
      report({
        code: error.code,
        severity: "warning",
        message: error.message,
        documentId,
        surfaceId,
      });
    });
    sequenceOverlay.setSelectionLabel(selectionPillLabel(selection));
  };
  const unsubscribeSelectionPill = store.subscribe(updateSelectionPill);
  updateSelectionPill();

  /**
   * The selection a panel switch or remount must reveal: core is authoritative
   * for this surface, and the adapter's last applied value is the fallback for
   * a surface whose core state has not caught up yet.
   */
  const currentSelectionProjection = (): OveSelectionProjection | null => {
    let selection: AdapterSelection | null = null;
    const core = session.selection(surfaceId);
    if (core.caret !== null) {
      selection = { kind: "caret", position: core.caret };
    } else {
      const spans = core.spans
        .filter((span) => span.kind === "range")
        .map((span) => ({ kind: "range" as const, start: span.start, end: span.end }));
      if (spans.length > 0) selection = { kind: "ranges", spans };
    }
    selection = selection ?? lastAdapterSelection;
    if (selection === null) return null;
    try {
      const document = session.document();
      return projectSelection(selection, document.residues.length, document.topology);
    } catch (error) {
      if (error instanceof OveConversionError) return null;
      throw error;
    }
  };

  /**
   * Centre the leftmost rendered selection layer in the fork's one-row linear
   * view. LinearView never scrolls to a selection on its own, so a rail opened
   * on a zoomed or large molecule would otherwise stay at base 1.
   */
  const centerLinearSelection = (): void => {
    if (unmounted) return;
    const linear = host.querySelector<HTMLElement>(".veLinearView");
    const scroller = linear?.querySelector<HTMLElement>(".veRowItemWrapper");
    if (linear === null || linear === undefined || scroller === null || scroller === undefined) {
      return;
    }
    const leftmost = leftmostLayer(linear);
    if (leftmost === null) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const targetRect = leftmost.getBoundingClientRect();
    const targetCenter =
      targetRect.left - scrollerRect.left + scroller.scrollLeft + targetRect.width / 2;
    const next = centeredScrollLeft(targetCenter, scroller.clientWidth, scroller.scrollWidth);
    if (Math.abs(next - scroller.scrollLeft) > 1) scroller.scrollLeft = next;
  };

  const scheduleLinearReveal = (): void => {
    requestAnimationFrame(() => {
      if (unmounted) return;
      centerLinearSelection();
    });
  };

  /**
   * Re-apply the current selection after a panel update. OVE's RowView scrolls
   * only when the caret or selection value it receives changes, so the view is
   * cleared and then restored on the next frame; LinearView has no such path
   * and is centred explicitly after it has rendered. Projection stamps keep the
   * whole sequence out of core, so the revision, History and saved bytes are
   * untouched.
   */
  const revealPanelSelection = (nextPanel: OvePanel): void => {
    if (nextPanel !== "sequence" && nextPanel !== "rail") return;
    const projected = currentSelectionProjection();
    if (projected === null) return;
    requestAnimationFrame(() => {
      if (unmounted) return;
      projectionStore.dispatch({
        type: "SELECTION_LAYER_CLEAR",
        payload: undefined,
        meta: { editorName },
      });
      projectionStore.dispatch({
        type: "CARET_POSITION_CLEAR",
        payload: undefined,
        meta: { editorName },
      });
      requestAnimationFrame(() => {
        if (unmounted) return;
        // Read core again: a selection can change between the two frames, and
        // the newest value must win over the one that prompted the switch.
        dispatchSelectionProjection(currentSelectionProjection() ?? projected, projectionStore);
        if (nextPanel === "rail") {
          requestAnimationFrame(() => {
            if (!unmounted) centerLinearSelection();
          });
        }
      });
    });
  };

  const handle: OveSurfaceHandle = {
    documentId,
    surfaceId,
    editorName,
    project(): void {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "project");
      }
      render(session.document());
    },
    submitCommand(command: unknown): TransactionResult {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "submitCommand");
      }
      return sink.submit(command);
    },
    submitOperation(operation: DocumentOperation): TransactionResult {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "submitOperation");
      }
      return sink.submitOperation(operation);
    },
    undo(): TransactionResult {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "undo");
      }
      return sink.undo();
    },
    redo(): TransactionResult {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "redo");
      }
      return sink.redo();
    },
    setViewSelection(selection: AdapterSelection | null): void {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "setViewSelection");
      }
      const document = session.document();
      const projected = projectSelection(selection, document.residues.length, document.topology);
      lastAdapterSelection = selection;
      sequenceOverlay.setSelectionLabel(selectionPillLabel(selection));
      applyAdditionalSelectionLayers(projected.additionalSelectionLayers);
      // Reason: a joined selection needs more than one pair. The primary span
      // goes in the one pair the fork holds and the rest travel as additional
      // layers, so the projection store draws the view without being translated
      // back into a single-range core command that would erase the joined
      // selection it came from.
      dispatchSelectionProjection(
        projected,
        projected.additionalSelectionLayers.length > 0 ? projectionStore : store,
      );
      if (currentPanel === "rail") scheduleLinearReveal();
    },
    revealSelection(): void {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "revealSelection");
      }
      revealPanelSelection(currentPanel);
    },
    setPanel(nextPanel: OvePanel): void {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "setPanel");
      }
      if (!Object.hasOwn(PANEL_CONFIG, nextPanel)) {
        throw new Error(`Unknown OVE panel ${String(nextPanel)}`);
      }
      if (nextPanel === currentPanel) {
        return;
      }
      currentPanel = nextPanel;
      // The Editor keeps its rotation/zoom state across panel changes, so the
      // map view survives a trip through the sequence and linear panels.
      updateEditor(projectionStore, editorName, panelConfiguration(nextPanel));
      host.dataset["ovePanel"] = nextPanel;
      revealPanelSelection(nextPanel);
    },
    showAlignment(run: OveAlignmentRun): void {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "showAlignment");
      }
      // Reason: the fork's own panel opener and run upsert are reused, in the
      // same order its alignment tool uses. No panelMap override and no second
      // viewer exist, and neither dispatch is a document mutation, so core sees
      // nothing and the revision and History stay put.
      const createNewAlignment = oveActions["createNewAlignment"];
      if (createNewAlignment !== undefined) {
        store.dispatch(
          createNewAlignment(
            {
              type: "alignment",
              id: run.id,
              name: run.name,
              allowTrackRearrange: false,
              allowTrackNameEdit: false,
              allowTrimming: false,
            },
            { editorName },
          ),
        );
      }
      addAlignment(store, run);
    },
    setMapOrientation(orientation: MapOrientation): void {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "setMapOrientation");
      }
      if (currentPanel === "sequence") {
        // A sequence surface has no map to reorient; its panel is chosen by the
        // shell's tabs, not by the map's circular/linear choice.
        return;
      }
      const previousPanel = currentPanel;
      const nextPanel = mapPanelForOrientation(orientation);
      if (nextPanel === previousPanel) return;
      // Reason: a panel switch resends `panelsShown`. Only the map entry is
      // replaced, so an alignment tab stays open (and stays active when it was)
      // and the stored selection layers travel with the new map entry. A full
      // `panelConfiguration` would drop both.
      const geometry = panelGeometry(nextPanel, viewOptions, displayOptions);
      const existing = readPanelsShown();
      const preserved =
        existing === null
          ? null
          : replacePanelPreservingOthers(
              existing,
              PANEL_CONFIG[previousPanel].id,
              panelEntry(nextPanel, geometry),
            );
      currentPanel = nextPanel;
      updateEditor(projectionStore, editorName, {
        panelsShown: preserved ?? [[panelEntry(nextPanel, geometry)]],
        annotationVisibility: { ...geometry.annotationVisibility, ...cutsiteVisibility(geometry) },
        annotationLabelVisibility: geometry.annotationLabelVisibility,
        ...geometry.editorProps,
      });
      host.dataset["ovePanel"] = nextPanel;
      revealPanelSelection(nextPanel);
    },
    setDisplayOptions(next: MapDisplayOptions): void {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "setDisplayOptions");
      }
      displayOptions = next;
      // Reason: the Display menu changes only visibility records. A full panel
      // configuration would replace `panelsShown` and drop the selection
      // layers, so the update merges these two records like `setViewOptions`.
      const geometry = panelGeometry(currentPanel, viewOptions, displayOptions);
      updateEditor(projectionStore, editorName, {
        annotationVisibility: { ...geometry.annotationVisibility, ...cutsiteVisibility(geometry) },
        annotationLabelVisibility: geometry.annotationLabelVisibility,
      });
    },
    setMapEnzymes(names: readonly string[]): void {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "setMapEnzymes");
      }
      applyMapEnzymes(names);
    },
    setHighlightLayers(layers: readonly OveHighlightLayer[]): void {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "setHighlightLayers");
      }
      applyHighlightLayers(layers);
    },
    visibleRange(): VisibleResidueRange | null {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "visibleRange");
      }
      if (panel !== "sequence") return null;
      const rowView = host.querySelector<HTMLElement>(".veRowView");
      return rowView === null
        ? null
        : readVisibleRange(rowView, session.document().residues.length);
    },
    setViewOptions(next: ViewOptions): void {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "setViewOptions");
      }
      viewOptions = next;
      // Reason: a toggle changes only the two visibility records. Sending the
      // full panel configuration here (as a mount does) would replace
      // `panelsShown`, dropping the `additionalSelectionLayers` a joined
      // selection draws. The Editor's update reducer merges these props, so the
      // panel keeps its rotation, zoom, scroll and selection layers.
      const geometry = panelGeometry(currentPanel, viewOptions, displayOptions);
      updateEditor(projectionStore, editorName, {
        annotationVisibility: { ...geometry.annotationVisibility, ...cutsiteVisibility(geometry) },
        annotationLabelVisibility: geometry.annotationLabelVisibility,
      });
    },
    getState(): SurfaceState {
      if (unmounted) {
        throw new SurfaceDisposedError(documentId, surfaceId, "getState");
      }
      const document = session.document();
      const editorState = readEditorState();
      const ids = editorAnnotationIds(editorState, projectedAnnotationIds(currentSequenceData));
      const selection = editorSelection(editorState, document, (error) => {
        report({
          code: error.code,
          severity: "warning",
          message: error.message,
          documentId,
          surfaceId,
        });
      });
      const coreSelection = session.selection(surfaceId);
      const readout = selectionReadout(document, {
        spans: coreSelection.spans,
        caret: coreSelection.caret,
      });
      return {
        documentId,
        surfaceId,
        editorName,
        panel: currentPanel,
        revision: document.revision,
        featureIds: ids.featureIds,
        primerIds: ids.primerIds,
        translationIds: ids.translationIds,
        selection,
        coreSelection: { spans: coreSelection.spans, caret: coreSelection.caret },
        readout,
        canUndo: session.canUndo(),
        canRedo: session.canRedo(),
        historyEvents: session.history()?.events.length ?? null,
        blockedMutations: [...blocked],
      };
    },
    unmount(): void {
      if (unmounted) {
        return;
      }
      unmounted = true;
      unsubscribeSelectionPill();
      disposeVisibleRange();
      disposeAxisLabels();
      detach();
      sequenceOverlay.dispose();
      root.unmount();
      host.replaceChildren();
      delete host.dataset["oveDocumentId"];
      delete host.dataset["oveSurfaceId"];
      delete host.dataset["ovePanel"];
      delete host.dataset["oveEditorName"];
    },
  };

  registerSurfaceStore(handle, store);
  return handle;
}
