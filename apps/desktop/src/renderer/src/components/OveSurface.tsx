import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type RefObject,
} from "react";
import type {
  AdapterDiagnostic,
  DocumentWorkspace,
  OveSurfaceHandle,
  SurfaceCommands,
  VisibleResidueRange,
} from "@slapgene/ove-adapter";
import { mapPanelForTopology, mountOveSurface, type OvePanel } from "@slapgene/ove-adapter";
import type { MoleculeDocument } from "@slapgene/core";
import { surfaceIdFor, type DocumentPanel, type SurfaceVariant } from "../layout";
import { historyHighlights } from "../history-highlight";
import { searchHighlights } from "../search-highlight";
import { applyOveA11y } from "../ove-a11y";
import { useViewerControls } from "./PlasmidViewControls";
import { currentViewOptions, loadViewOptions, subscribeViewOptions } from "../view-options";
import {
  circularContentExtents,
  computeCircularFitScale,
  type CircularContentExtents,
  type MapContentRect,
} from "./static-map-label";
import {
  circularRotationChromeVisible,
  createCircularRotationGuard,
} from "./circular-rotation-guard";
import "./viewer-map.css";

interface OveSurfaceProps {
  readonly workspace: DocumentWorkspace;
  readonly documentId: string;
  readonly panel: DocumentPanel;
  readonly variant: SurfaceVariant;
  /** Paint the surface; a hidden mounted surface only retains OVE view state. */
  readonly visible: boolean;
  /** Accept pointer input and mark the pane's current view. */
  readonly active: boolean;
  readonly revision: number;
  /** The document topology: a linear map mounts OVE LinearView, not a circle. */
  readonly topology: "linear" | "circular";
  /** The shell's enzyme selection; the map draws exactly these enzymes. */
  readonly mapEnzymes: readonly string[];
  /**
   * A feature or primer edit gesture on the mounted surface. The shell resolves
   * the annotation, owns the dialog and refuses a joined span by name.
   */
  readonly onAnnotationEdit?: (kind: "feature" | "primer", annotationId: string) => void;
  /** Shell commands the surface's own context menus may reach. */
  readonly commands?: SurfaceCommands;
  readonly onDiagnostic?: (message: string) => void;
  /** A sequence surface reports the residue range its scroll box shows. */
  readonly onVisibleRangeChange?: (range: VisibleResidueRange | null) => void;
  /** True while this surface's document is the pane's active document. */
  readonly reportVisibleRange?: boolean;
  readonly onSurfaceMounted?: (
    surfaceId: string,
    panel: DocumentPanel,
    handle: OveSurfaceHandle,
  ) => () => void;
}

interface Refusal {
  readonly heading: string;
  readonly reason: string;
}

/**
 * Read the document this host slot is bound to without letting a stale pane
 * blank the window. A pane can render once after its session is gone: a close
 * whose surface teardown throws still deletes the session (`workspace.close`)
 * before the store publishes the failure, so the published snapshot can name a
 * closed document. `workspace.document` throws for that id, and a throw in
 * render unmounts the React root; this slot then renders inert until the pane
 * reconciles away instead of taking the whole window with it.
 */
function readDocument(workspace: DocumentWorkspace, documentId: string): MoleculeDocument | null {
  try {
    return workspace.document(documentId);
  } catch {
    return null;
  }
}

/**
 * Decide whether this host slot may mount OVE at all. The pinned adapter's
 * projection accepts DNA documents only (`projection.ts` throws
 * `R1c projection only supports DNA documents` on any other molecule), so a
 * non-DNA document gets a named refusal instead of a mount; the mount failure
 * arm is defence in depth for any other projection throw, so no surface can
 * blank the renderer.
 */
function refusalFor(
  document: MoleculeDocument,
  panel: DocumentPanel,
  mountFailure: string | null,
): Refusal | null {
  const viewName = panel === "map" ? "map" : "sequence";
  if (mountFailure !== null) {
    return {
      heading: `The ${viewName} surface could not be mounted`,
      reason: `The pinned OVE adapter refused this document: ${mountFailure}`,
    };
  }
  if (document.molecule === "dna") return null;
  const molecule = document.molecule.toUpperCase();
  return {
    heading: `${molecule} documents have no OVE surface yet`,
    reason:
      `The pinned OVE adapter projects DNA documents only, so this ${molecule} document has no ${viewName} view. ` +
      `The document itself is intact, not empty: it holds ${String(document.residues.length)} residues.`,
  };
}

/**
 * One real OVE surface bound to the workspace session of its document. The
 * surface id carries the document, the panel and (only for a duplicated
 * document) the pane variant, so two panes showing one document keep their own
 * zoom, scroll and core selection. A document the pinned adapter cannot
 * project (any non-DNA molecule today) shows the accessible refusal panel in
 * this same host slot instead of mounting OVE, and a projection that throws
 * anyway becomes the same refusal through the diagnostic seam.
 */
function ovePanelFor(
  panel: DocumentPanel,
  topology: "linear" | "circular",
  orientation: Parameters<typeof mapPanelForTopology>[1],
): OvePanel {
  return panel === "map" ? mapPanelForTopology(topology, orientation) : "sequence";
}

/** A throw's message, whatever the surface threw. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Every persistent layer this document draws: the selected History event's
 * replaced and inserted regions, then the Find bar's matches. They share the
 * fork's additional-selection channel, so a search never erases a History
 * colour and a History selection never erases a match.
 */
function mergedHighlightLayers(documentId: string): ReturnType<typeof searchHighlights.layersFor> {
  const historyLayers = historyHighlights.layersFor(documentId);
  const searchLayers = searchHighlights.layersFor(documentId);
  if (searchLayers.length === 0) return historyLayers;
  if (historyLayers.length === 0) return searchLayers;
  return [...historyLayers, ...searchLayers];
}

/** Dispose a partially mounted surface; a failed teardown must not mask the throw. */
function disposeMountedSurface(handle: OveSurfaceHandle | null): void {
  if (handle === null) return;
  try {
    handle.unmount();
  } catch {
    // The refusal replaces this host anyway; a failed teardown of a
    // surface that never projected must not mask the original error.
  }
}

/** The annotation-edit callbacks, present only when the shell supplied one. */
function annotationEditOptions(onAnnotationEdit: OveSurfaceProps["onAnnotationEdit"]): {
  readonly onEditFeature?: (annotationId: string) => void;
  readonly onEditPrimer?: (annotationId: string) => void;
} {
  if (onAnnotationEdit === undefined) return {};
  return {
    onEditFeature: (annotationId: string) => {
      onAnnotationEdit("feature", annotationId);
    },
    onEditPrimer: (annotationId: string) => {
      onAnnotationEdit("primer", annotationId);
    },
  };
}

function commandOptions(commands: OveSurfaceProps["commands"]): {
  readonly commands?: SurfaceCommands;
} {
  return commands === undefined ? {} : { commands };
}

/** The host slot's class list: visible and active are separate states. */
function surfaceClassName(visible: boolean, active: boolean): string {
  const names = ["ove-surface"];
  if (visible) names.push("ove-surface--visible");
  if (active && visible) names.push("ove-surface--active");
  return names.join(" ");
}

/** The visible-range option, present only for a sequence mount. */
function visibleRangeOptions(
  panel: DocumentPanel,
  onVisibleRangeChange: OveSurfaceProps["onVisibleRangeChange"],
  publish: (range: VisibleResidueRange | null) => void,
): { readonly onVisibleRangeChange?: (range: VisibleResidueRange | null) => void } {
  if (panel !== "sequence" || onVisibleRangeChange === undefined) return {};
  return { onVisibleRangeChange: publish };
}

interface ViewerMapFit {
  readonly scale: number;
  readonly measuredWidth: number;
  readonly measuredHeight: number;
}

const VIEWER_MAP_FIT_INITIAL: ViewerMapFit = {
  scale: 1,
  measuredWidth: 0,
  measuredHeight: 0,
};

/** Leaf SVG elements that actually paint content inside the circular map. */
const VIEWER_DRAWN_TAGS = new Set([
  "path",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "rect",
  "text",
  "tspan",
  "image",
  "foreignobject",
]);

const VIEWER_NON_CONTENT_ANCESTORS =
  ".veHiddenAxis, defs, clipPath, mask, symbol, pattern, linearGradient, radialGradient, marker";

function viewerContentRect(element: Element, origin: DOMRect): MapContentRect | null {
  const box = element.getBoundingClientRect();
  if (!(box.width > 0.01 && box.height > 0.01)) return null;
  const style = window.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return null;
  }
  return {
    left: box.left - origin.left,
    top: box.top - origin.top,
    width: box.width,
    height: box.height,
  };
}

function measuredViewerCircularContent(
  svg: Element,
  view: Element,
  origin: DOMRect,
): readonly MapContentRect[] {
  const nodes = [
    ...[...svg.querySelectorAll("*")].filter(
      (node) =>
        VIEWER_DRAWN_TAGS.has(node.tagName.toLowerCase()) &&
        node.closest(VIEWER_NON_CONTENT_ANCESTORS) === null,
    ),
    ...view.querySelectorAll<HTMLElement>(
      ".veCircularViewMiddleOfVectorText, .veCircularViewTextWrapper",
    ),
  ];
  return nodes.flatMap((node) => {
    const rect = viewerContentRect(node, origin);
    return rect === null ? [] : [rect];
  });
}

/** The top safe inset occupied by OVE's interactive controls over the canvas. */
function measuredViewerTopInset(host: HTMLElement, view: Element): number {
  const hostBox = host.getBoundingClientRect();
  if (!(hostBox.height > 0)) return 0;
  let inset = 0;
  for (const control of view.querySelectorAll<HTMLElement>(".ove-slider, .veTopRightContainer")) {
    const box = control.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    if (box.bottom <= hostBox.top || box.top >= hostBox.bottom) continue;
    inset = Math.max(inset, box.bottom - hostBox.top + 2);
  }
  return Math.min(inset, hostBox.height * 0.35);
}

/**
 * Measured circular fit for the main viewer map.
 *
 * The wrapped SVG is scaled inside the host around its centre; interactive
 * rotate/zoom sliders are siblings in OVE's markup and stay unscaled. The
 * measurement includes ring/labels/leaders/rulers, remeasures on resize,
 * layers, shape, selection and theme, and publishes the scale for CSS and
 * diagnostics without touching true molecule coordinates or zoom state.
 */
function useViewerMapFit(
  hostRef: RefObject<HTMLDivElement | null>,
  options: {
    readonly enabled: boolean;
    readonly panel: DocumentPanel;
    readonly measureKey: string;
  },
): ViewerMapFit {
  const [fit, setFit] = useState<ViewerMapFit>(VIEWER_MAP_FIT_INITIAL);
  const appliedScaleRef = useRef(1);

  useLayoutEffect(() => {
    if (!options.enabled || options.panel !== "map") return undefined;
    const host = hostRef.current;
    if (host === null) return undefined;
    let cancelled = false;
    let frame = 0;
    let attempts = 0;

    const commitFit = (view: HTMLElement, svg: HTMLElement): void => {
      const origin = host.getBoundingClientRect();
      const width = Math.max(0, host.clientWidth);
      const height = Math.max(0, host.clientHeight);
      if (!(width > 0 && height > 0)) return;
      const rects = measuredViewerCircularContent(svg, view, origin);
      const viewBox = view.getBoundingClientRect();
      const center = {
        x: viewBox.left + viewBox.width / 2 - origin.left,
        y: viewBox.top + viewBox.height / 2 - origin.top,
      };
      const extents: CircularContentExtents = circularContentExtents(rects, center.x, center.y);
      const hasContent = extents.left + extents.right + extents.top + extents.bottom > 0;
      if (!hasContent) {
        if (attempts < 30) {
          attempts += 1;
          frame = window.requestAnimationFrame(() => {
            frame = 0;
            apply();
          });
        }
        return;
      }
      const nextScale = computeCircularFitScale(
        extents,
        {
          width,
          height,
          topInset: measuredViewerTopInset(host, view),
          margin: 4,
        },
        appliedScaleRef.current,
      );
      appliedScaleRef.current = nextScale;
      host.style.setProperty("--map-fit-scale", String(nextScale));
      const measuredWidth = Math.round((extents.left + extents.right) * 100) / 100;
      const measuredHeight = Math.round((extents.top + extents.bottom) * 100) / 100;
      setFit((current) =>
        Math.abs(current.scale - nextScale) < 0.005 &&
        Math.abs(current.measuredWidth - measuredWidth) < 0.5 &&
        Math.abs(current.measuredHeight - measuredHeight) < 0.5
          ? current
          : { scale: nextScale, measuredWidth, measuredHeight },
      );
    };

    const apply = (): void => {
      if (cancelled) return;
      const view = host.querySelector<HTMLElement>(".veCircularView");
      const svg = view?.querySelector<HTMLElement>(".circularViewSvg") ?? null;
      if (view === null || svg === null) {
        appliedScaleRef.current = 1;
        host.style.setProperty("--map-fit-scale", "1");
        setFit((current) =>
          current.scale === 1 && current.measuredWidth === 0 && current.measuredHeight === 0
            ? current
            : VIEWER_MAP_FIT_INITIAL,
        );
        return;
      }
      if (svg.classList.contains("veHideLabels")) return;
      commitFit(view, svg);
    };

    const schedule = (): void => {
      if (cancelled || frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        attempts = 0;
        if (mutationsGuard.shouldDeferLayoutFit()) {
          mutationsGuard.deferPendingFit();
          return;
        }
        apply();
      });
    };
    const mutations = new MutationObserver((records) => {
      if (mutationsGuard.observeMutations(records, host)) schedule();
    });
    const scheduleLayoutChange = (): void => {
      if (mutationsGuard.shouldDeferLayoutFit()) {
        mutationsGuard.deferPendingFit();
        return;
      }
      schedule();
    };
    const mutationsGuard = createCircularRotationGuard({
      isRotationChromeVisible: () => circularRotationChromeVisible(host),
      onDeferredFit: schedule,
    });
    const resizes = new ResizeObserver(scheduleLayoutChange);
    const themeObserver = new MutationObserver(scheduleLayoutChange);
    window.addEventListener("resize", scheduleLayoutChange);
    mutations.observe(host, {
      attributes: true,
      attributeFilter: ["class", "d", "points", "style", "transform"],
      childList: true,
      subtree: true,
    });
    resizes.observe(host);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    void document.fonts?.ready.then(scheduleLayoutChange);
    apply();
    return (): void => {
      cancelled = true;
      if (frame !== 0) window.cancelAnimationFrame(frame);
      mutationsGuard.dispose();
      mutations.disconnect();
      resizes.disconnect();
      themeObserver.disconnect();
      window.removeEventListener("resize", scheduleLayoutChange);
    };
  }, [hostRef, options.enabled, options.measureKey, options.panel]);

  return fit;
}

/** The measured-fit trigger: any input that can change the drawn map content. */
function viewerMapFitMeasureKey(
  panel: DocumentPanel,
  topology: "linear" | "circular",
  controls: ReturnType<typeof useViewerControls>[0],
  mapEnzymes: readonly string[],
  revision: number,
  visible: boolean,
  document: MoleculeDocument | null,
): string {
  return [
    panel,
    topology,
    controls.orientation,
    controls.display.showEnzymes ? "1" : "0",
    controls.display.showFeatures ? "1" : "0",
    controls.display.showPrimers ? "1" : "0",
    controls.display.showTranslationsAndOrfs ? "1" : "0",
    controls.display.showColors ? "1" : "0",
    controls.display.showLocations ? "1" : "0",
    mapEnzymes.join(","),
    String(revision),
    visible ? "visible" : "hidden",
    String(document?.residues.length ?? 0),
  ].join("|");
}

/** Forward only error diagnostics to the shell's own message seam. */
function diagnosticOptions(onDiagnostic: OveSurfaceProps["onDiagnostic"]): {
  readonly onDiagnostic?: (diagnostic: AdapterDiagnostic) => void;
} {
  if (onDiagnostic === undefined) return {};
  return {
    onDiagnostic: (diagnostic) => {
      if (diagnostic.severity === "error") onDiagnostic(diagnostic.message);
    },
  };
}

export function OveSurface({
  workspace,
  documentId,
  panel,
  variant,
  visible,
  active,
  revision,
  topology,
  mapEnzymes,
  onAnnotationEdit,
  commands,
  onDiagnostic,
  onVisibleRangeChange,
  reportVisibleRange = false,
  onSurfaceMounted,
}: OveSurfaceProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const surfaceId = surfaceIdFor(documentId, panel, variant);
  const [mountFailure, setMountFailure] = useState<string | null>(null);
  // Reason: the map's circular/linear choice and the Display checks are applied
  // to a live editor instead of being part of the mount identity. The store
  // keeps them across a remount, and a ref carries the current values into the
  // mount effect, so changing one never remounts OVE or loses the view state.
  // Every view of this document shares the Display checks; the orientation
  // stays with the surface, because a map and a sequence row are different
  // projections of the same molecule.
  const [controls] = useViewerControls(surfaceId, topology, documentId);
  const controlsRef = useRef(controls);
  controlsRef.current = controls;
  // Reason: the toggles are applied to a live editor instead of being part of
  // the mount identity. A ref carries the current values into the mount effect
  // and to the handle, so changing a toggle never remounts OVE or loses the
  // view state.
  const viewOptionsRef = useRef(currentViewOptions());
  // Reason: the callback is read at mount and on every publish, but a new
  // identity must not remount OVE or lose its view state.
  const visibleRangeRef = useRef(onVisibleRangeChange);
  visibleRangeRef.current = onVisibleRangeChange;
  const reportVisibleRangeRef = useRef(reportVisibleRange);
  reportVisibleRangeRef.current = reportVisibleRange;
  // Reason: the sequence watcher polls, so publishing an unchanged range would
  // re-render the pane four times a second for no visible change.
  const lastVisibleRangeRef = useRef<string>("");
  const handleRef = useRef<OveSurfaceHandle | null>(null);
  const publishVisibleRange = (range: VisibleResidueRange | null): void => {
    if (!reportVisibleRangeRef.current) return;
    const key = range === null ? "" : `${String(range.start)}:${String(range.end)}`;
    if (lastVisibleRangeRef.current === key) return;
    lastVisibleRangeRef.current = key;
    visibleRangeRef.current?.(range);
  };
  const wasVisibleRef = useRef(false);
  // Reason: the molecule and the residue count come from the workspace session
  // the pane already holds, the same one the mount below reads, so the guard
  // and the surface cannot disagree about which document this slot shows. A
  // session that is already gone (see readDocument) renders an inert host and
  // never mounts.
  const document = readDocument(workspace, documentId);
  const refusal = document === null ? null : refusalFor(document, panel, mountFailure);
  const mountable = document !== null && refusal === null;

  useEffect(() => {
    if (!mountable) return undefined;
    const host = hostRef.current;
    if (host === null) return undefined;
    let mountedHandle: OveSurfaceHandle | null = null;
    let detach = (): void => undefined;
    try {
      // The panel choice sits inside the mount arm so an unexpected topology
      // becomes the same named refusal as a failed projection, never a throw
      // that blanks the window.
      const ovePanel: OvePanel = ovePanelFor(panel, topology, controlsRef.current.orientation);
      const handle = mountOveSurface(host, {
        session: workspace.session(documentId),
        documentId,
        surfaceId,
        panel: ovePanel,
        // Reason: a remounted surface (authority rebuild, pane move) applies
        // the current selection at mount; later changes reach the mounted
        // handle through `setMapEnzymes` from the shell's enzyme effect.
        mapEnzymes,
        viewOptions: viewOptionsRef.current,
        display: controlsRef.current.display,
        // Reason: the History selection or an open Find query may already be
        // active when this slot mounts (a pane move, an authority rebuild), so
        // the mount applies the stored layers the same way it applies the
        // selection.
        highlightLayers: mergedHighlightLayers(documentId),
        ...visibleRangeOptions(panel, onVisibleRangeChange, publishVisibleRange),
        ...annotationEditOptions(onAnnotationEdit),
        ...commandOptions(commands),
        ...diagnosticOptions(onDiagnostic),
      });
      mountedHandle = handle;
      handleRef.current = handle;
      detach = workspace.attachSurface({
        documentId,
        surfaceId,
        dispose: () => {
          handle.unmount();
        },
      });
      const unregister = onSurfaceMounted?.(surfaceId, panel, handle);
      const disposeA11y = applyOveA11y(host, panel === "map" ? "Map" : "Sequence");
      return (): void => {
        disposeA11y();
        unregister?.();
        detach();
        handleRef.current = null;
        handle.unmount();
      };
    } catch (error) {
      // Reason: the initial projection runs inside mountOveSurface and a throw
      // there would otherwise escape the effect and blank the whole renderer.
      // It becomes the same named refusal in this host slot and travels the
      // existing onDiagnostic seam, so the rest of the pane stays usable.
      disposeMountedSurface(mountedHandle);
      const message = errorMessage(error);
      setMountFailure(message);
      onDiagnostic?.(message);
      return undefined;
    }
    // `mapEnzymes` is deliberately absent: the mount applies the selection it
    // mounts with, and a later change reaches the live surface through the
    // handle, so changing enzymes never remounts the editor or loses its view.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- remounting on an enzyme change would reset rotation, zoom and scroll
  }, [
    workspace,
    documentId,
    panel,
    surfaceId,
    topology,
    onAnnotationEdit,
    commands,
    onDiagnostic,
    onSurfaceMounted,
    mountable,
  ]);

  /**
   * A hidden surface stays mounted so it keeps its rotation, zoom and scroll.
   * That also means OVE never re-runs its scroll-to-selection path when the
   * shell shows the surface again, so a rail panned away (or a row view whose
   * selection arrived while it was hidden) can open at base 1. Re-apply the
   * document selection on the hidden-to-visible transition; this is view state
   * only and never edits the document.
   */
  useEffect(() => {
    if (!visible) {
      wasVisibleRef.current = false;
      return;
    }
    if (panel === "sequence") {
      const handle = handleRef.current;
      if (handle !== null) publishVisibleRange(handle.visibleRange());
    }
    const wasVisible = wasVisibleRef.current;
    wasVisibleRef.current = true;
    if (wasVisible) return;
    const handle = handleRef.current;
    if (handle === null) return;
    try {
      handle.revealSelection();
    } catch {
      // A surface disposed between the paint and this effect has nowhere to
      // scroll; its replacement mounts with the current selection.
    }
  }, [panel, visible]);

  /**
   * Subscribe once per host slot. The first read applies the persisted values to
   * the editor already mounted; later publishes (a saved preference) reach the
   * handle directly. Neither path remounts OVE or touches the document.
   */
  useEffect(() => {
    const apply = (options: ReturnType<typeof currentViewOptions>): void => {
      viewOptionsRef.current = options;
      const handle = handleRef.current;
      if (handle === null) return;
      try {
        handle.setViewOptions(options);
      } catch {
        // A surface disposed between the publish and this call has nowhere to
        // draw; its replacement mounts with `viewOptionsRef` already set.
      }
    };
    const unsubscribe = subscribeViewOptions(apply);
    void loadViewOptions(window.slapgene).then(() => {
      apply(currentViewOptions());
    });
    return unsubscribe;
  }, []);

  /**
   * Apply this view's circular/linear choice and Display checks. The mount
   * already used the values a remount read from the same store; later changes
   * reach the live handle, which keeps zoom, scroll and selection layers.
   */
  useEffect(() => {
    const handle = handleRef.current;
    if (handle === null) return;
    try {
      if (panel === "map") handle.setMapOrientation(controls.orientation);
      handle.setDisplayOptions(controls.display);
    } catch {
      // A surface disposed between the store update and this call has nowhere
      // to draw; its replacement mounts with the stored values already applied.
    }
  }, [panel, controls]);

  /**
   * History Colors and Find matches share the surface's persistent highlight
   * channel. The stores are per document, so a pane showing another document
   * never borrows them, and a cleared entry removes only its own layers.
   */
  useEffect(() => {
    const apply = (changedDocumentId: string): void => {
      if (changedDocumentId !== documentId) return;
      const handle = handleRef.current;
      if (handle === null) return;
      try {
        handle.setHighlightLayers(mergedHighlightLayers(documentId));
      } catch {
        // A surface disposed between the publish and this call has nowhere to
        // draw; its replacement mounts with `layersFor` already applied.
      }
    };
    const unsubscribeHistory = historyHighlights.subscribe(apply);
    const unsubscribeSearch = searchHighlights.subscribe(apply);
    apply(documentId);
    return (): void => {
      unsubscribeHistory();
      unsubscribeSearch();
    };
  }, [documentId]);

  const mapFitMeasureKey = viewerMapFitMeasureKey(
    panel,
    topology,
    controls,
    mapEnzymes,
    revision,
    visible,
    document,
  );
  // Reason: a hidden surface stays mounted to keep its OVE state, but a fit
  // scan over every drawn SVG node cannot change anything the user sees while
  // it is hidden. The visible-to-hidden change re-runs this effect and measures
  // again when the map is shown.
  const mapFit = useViewerMapFit(hostRef, {
    enabled: panel === "map" && mountable && visible,
    panel,
    measureKey: mapFitMeasureKey,
  });
  const mapFitStyle = { "--map-fit-scale": String(mapFit.scale) } as CSSProperties;
  const className = surfaceClassName(visible, active);

  return (
    <div
      className={className}
      data-testid={`ove-surface-${panel}`}
      data-document-id={documentId}
      data-surface-id={surfaceId}
      data-panel={panel}
      data-variant={variant}
      data-map-orientation={panel === "map" ? controls.orientation : undefined}
      data-map-fit-scale={mapFit.scale}
      data-map-measured-width={mapFit.measuredWidth}
      data-map-measured-height={mapFit.measuredHeight}
      data-revision={revision}
      data-active={String(active && visible)}
    >
      {refusal === null ? (
        <div className="ove-surface__host" ref={hostRef} style={mapFitStyle} />
      ) : (
        <div className="ove-surface__refusal" role="status" data-testid={`ove-refusal-${panel}`}>
          <h2 className="ove-surface__refusal-heading">{refusal.heading}</h2>
          <p className="ove-surface__refusal-reason">{refusal.reason}</p>
          <p className="ove-surface__refusal-usable">
            The document tab, the status bar, the Features, Primers and History tables, and save and
            reopen all keep working.
          </p>
        </div>
      )}
    </div>
  );
}
