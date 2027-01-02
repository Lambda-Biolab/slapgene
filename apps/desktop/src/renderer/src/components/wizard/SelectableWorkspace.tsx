/**
 * Selectable DNA workspace inside the assembly wizard.
 *
 * The adapter's read-only surface (`mountReadOnlySurface` through
 * `useReadOnlySurfaceMount`) over the adapter's own `projectDocument`
 * projection: the dialog's documents stay authoritative and no second document
 * state exists here. Gestures come back as one core `Span` through
 * `assembly-workspace-model.ts`, which owns the inclusive/half-open conversion
 * and refuses a wrapped selection by name.
 *
 * Views: `Map` (the fork's circular or linear map, by topology), `Sequence`
 * (the wrapped rows of actual bases), `Enzymes` (the science site search, one
 * clickable row per cut) and `Primers` (the document's primers, from the same
 * projection). A view with nothing honest to show is disabled with the named
 * reason in the strip rather than rendering an empty pane.
 *
 * Nothing here digests, searches, trims or designs: enzyme rows are built from
 * `@slapgene/science` sites by the caller, primers come from the projection,
 * and the map draws only the document's own annotations. The map's enzyme
 * filter is derived from those same caller-supplied site rows; an empty list
 * draws no cut sites, and displaying them never writes the document or changes
 * a chosen preparation cut.
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { isRangeSpan, type MoleculeDocument, type Span } from "@slapgene/core";
import {
  AdapterDocumentError,
  attachMarkerActivation,
  projectDocument,
  type AdapterSelection,
  type MapDisplayKey,
  type MapDisplayOptions,
  type MapOrientation,
  type OveSequenceData,
  type ReadOnlyAnnotationGesture,
} from "@slapgene/ove-adapter";

import "./selectable-workspace.css";
import "../viewer-map.css";

import {
  describeWorkspaceSelection,
  selectionFromOve,
  workspaceRows,
  type WorkspaceRow,
  type WorkspaceSelectionOutcome,
  type WorkspaceView,
} from "../../assembly-workspace-model";
import { toggleDisplayOption, useViewerControls } from "../PlasmidViewControls";
import { ViewerWorkspaceToolbar } from "./ViewerWorkspaceToolbar";
import {
  workspaceDisplayEntries,
  workspaceDisplayVisibility,
  workspaceEnzymeNames,
  workspaceEnzymeReason,
  workspaceHasDenseSites,
  workspaceMapSites,
  workspaceSelectedSiteKeys,
} from "./workspace-view";
import { MapMarkerCallouts, MapSiteLegend } from "../map-marker-callouts";
import { readOnlyMountIdentity, useReadOnlySurfaceMount } from "../read-only-mount";
import {
  circularContentExtents,
  computeCircularFitScale,
  fittedLinearHeight,
  verticalContentBottom,
  verticalContentSpan,
  type CircularContentExtents,
  type MapContentRect,
} from "../static-map-label";
import {
  circularRotationChromeVisible,
  createCircularRotationGuard,
} from "../circular-rotation-guard";
import {
  cutSiteMarkers,
  highlightRangesForGroups,
  isDenseSiteSet,
  markerInteractionEnabled as markerLayersAreInteractive,
  selectionLayersForHighlightGroups,
  selectionLayersForMarkers,
  validMarkerPositions,
  type StaticMapHighlightGroup,
  type StaticMapMarker,
  type StaticMapSite,
} from "../map-selection-layers";

/** The canvas border is 1 px each side; the view fits inside it. */
const CANVAS_BORDER = 2;
/**
 * The map's floor inside a quadrant. 260 px is the packet's minimum at
 * 1280x800; the extra 40 px is the strip, so the canvas itself clears it in the
 * stacked layout too.
 */
export const SELECTABLE_WORKSPACE_MIN_HEIGHT = 300;

const MAP_VISIBILITY = {
  features: true,
  primers: true,
  cutsites: false,
  cutsitesInSequence: false,
  translations: false,
  warnings: false,
  orfs: false,
  axis: true,
  axisNumbers: true,
  sequence: false,
  reverseSequence: false,
  fivePrimeThreePrimeHints: false,
  dnaColors: true,
} as const;

const SEQUENCE_VISIBILITY = {
  ...MAP_VISIBILITY,
  axis: false,
  sequence: true,
  dnaColors: true,
} as const;

type Projection =
  | { readonly ok: true; readonly sequenceData: OveSequenceData }
  | { readonly ok: false; readonly code: string; readonly reason: string };

function projectionMessage(error: unknown): string {
  if (error instanceof AdapterDocumentError) {
    const detail = error.diagnostics[0]?.message;
    return detail === undefined ? error.message : `${error.message}: ${detail}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Project one document, or name why the workspace cannot draw it. */
export function projectWorkspaceDocument(
  document: MoleculeDocument | null,
  testId: string,
  noDocumentReason = "Choose a source document for this step to see its map",
): Projection {
  if (document === null) {
    return {
      ok: false,
      code: "assembly.workspace.no-document",
      reason: noDocumentReason,
    };
  }
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: "assembly.workspace.non-dna",
      reason: `The workspace projects DNA only; "${document.name}" is a ${document.molecule} document`,
    };
  }
  try {
    const projected = projectDocument(document, {
      surfaceId: `${testId}:${document.documentId}:${String(document.revision)}`,
    });
    return { ok: true, sequenceData: projected.sequenceData };
  } catch (error) {
    return {
      ok: false,
      code: "assembly.workspace.projection-failed",
      reason: projectionMessage(error),
    };
  }
}

/**
 * The map draws the molecule as its topology says; the sequence view always
 * uses a linear row so a circular document's bases are readable.
 */
export function viewSequenceData(
  sequenceData: OveSequenceData,
  view: "map" | "sequence",
): OveSequenceData {
  if (view === "map") return sequenceData;
  return sequenceData.circular ? { ...sequenceData, circular: false } : { ...sequenceData };
}

/** The OVE annotation flags, widened from the `as const` defaults so layers can toggle them. */
type WorkspaceAnnotationVisibility = Readonly<Record<string, boolean>>;

/** The view-only circular/horizontal display choice; topology is untouched. */
export type WorkspaceDisplayStyle = "circular" | "horizontal";

/** The Display layers a user may toggle, independent of the view tab. */
export type WorkspaceDisplayLayer =
  | "features-primers"
  | "features"
  | "primers"
  | "translations"
  | "none";

/**
 * The projection handed to OVE for one view and display style.
 *
 * A horizontal display of a circular source is only a drawing choice: the
 * caller's document and its `circular` flag are never written here. The
 * sequence view always uses numbered linear rows.
 */
export function workspaceDisplaySequenceData(
  sequenceData: OveSequenceData,
  view: "map" | "sequence",
  style: WorkspaceDisplayStyle,
): OveSequenceData {
  if (view === "sequence") return viewSequenceData(sequenceData, "sequence");
  if (style === "horizontal") return { ...sequenceData, circular: false };
  return sequenceData;
}

/**
 * The display style the projection actually draws.
 *
 * A circular source can be drawn either way (the user's choice), but a linear
 * source has no circular drawing: the pinned surface renders it horizontally
 * whatever the toggle says. Returning `horizontal` there keeps the pressed
 * state honest instead of claiming a shape the map does not show.
 */
function effectiveDisplayStyle(
  sequenceData: OveSequenceData | null,
  chosen: WorkspaceDisplayStyle,
): WorkspaceDisplayStyle {
  return sequenceData !== null && !sequenceData.circular ? "horizontal" : chosen;
}

/** Layers the legacy Display dropdown writes into the OVE annotation visibility. */
export function workspaceLayerVisibility(
  view: "map" | "sequence",
  layer: WorkspaceDisplayLayer,
): WorkspaceAnnotationVisibility {
  const base = view === "map" ? MAP_VISIBILITY : SEQUENCE_VISIBILITY;
  switch (layer) {
    case "features":
      return { ...base, features: true, primers: false, translations: false };
    case "primers":
      return { ...base, features: false, primers: true, translations: false };
    case "translations":
      return { ...base, features: false, primers: false, translations: true };
    case "none":
      return { ...base, features: false, primers: false, translations: false };
    default:
      return base;
  }
}

/**
 * Keep the existing finite `data-display-layer` vocabulary compatible with the
 * independent feature/primer checks.
 */
function workspaceLayerFromDisplay(
  display: Pick<MapDisplayOptions, "showFeatures" | "showPrimers" | "showTranslationsAndOrfs">,
): WorkspaceDisplayLayer {
  if (display.showFeatures && display.showPrimers) return "features-primers";
  if (display.showFeatures) return "features";
  if (display.showPrimers) return "primers";
  return display.showTranslationsAndOrfs ? "translations" : "none";
}

/**
 * Session key for one source's workspace view settings. The same source keeps
 * its orientation, layers and active view when the Vector and Fragment steps
 * remount the workspace; a different document never shares that state.
 */
function workspaceSourceKey(document: MoleculeDocument | null, testId: string): string {
  return document === null ? `workspace:${testId}:no-document` : `workspace:${document.documentId}`;
}

const WORKSPACE_VIEW_SESSION = new Map<string, WorkspaceView>();

function storedWorkspaceView(sourceKey: string): WorkspaceView {
  return WORKSPACE_VIEW_SESSION.get(sourceKey) ?? "map";
}

function workspaceDisplayKey(document: MoleculeDocument | null, sourceKey: string): string {
  return document === null ? sourceKey : document.documentId;
}

function workspaceTopology(document: MoleculeDocument | null): "linear" | "circular" {
  return document?.topology ?? "circular";
}

function displayStyleForOrientation(orientation: "circular" | "linear"): WorkspaceDisplayStyle {
  return orientation === "circular" ? "circular" : "horizontal";
}

function booleanAttribute(value: boolean): "true" | "false" {
  return value ? "true" : "false";
}

/**
 * The dialog's core selection as the adapter's typed selection.
 *
 * A caret stays a caret and a range stays one range span; the surface's own
 * projection validates the bounds, so this is a shape conversion only. A range
 * that is not a valid `RangeSpan` is not sent: the surface would refuse it, and
 * drawing no selection is the honest outcome for a selection core itself flags.
 */
function workspaceSelectionToAdapter(span: Span | null): AdapterSelection | null {
  if (span === null) return null;
  if (span.kind === "caret") return { kind: "caret", position: span.start };
  if (isRangeSpan(span)) return { kind: "ranges", spans: [span] };
  return null;
}

/**
 * An adapter gesture selection -> the model's own outcome, by the model's own
 * codes.
 *
 * The surface reports typed gestures, but the workspace's refusal contract is
 * the model's: this rebuilds the OVE-dialect input the model reads and delegates
 * to it, so a caret keeps the model's caret rules, a single range keeps its
 * inclusive-pair conversion, and an origin-crossing pair (which the surface
 * reports as its two arms) is refused by name exactly as a wrapped fork gesture
 * always was.
 */
function workspaceSpanFromGesture(
  selection: AdapterSelection | null,
  length: number,
  topology: "linear" | "circular",
): WorkspaceSelectionOutcome {
  if (selection === null) {
    return selectionFromOve({ selectionLayer: null, caretPosition: null }, length, topology);
  }
  if (selection.kind === "caret") {
    return selectionFromOve(
      { selectionLayer: null, caretPosition: selection.position },
      length,
      topology,
    );
  }
  const spans = selection.spans;
  const first = spans[0];
  if (spans.length === 1 && first !== undefined) {
    return selectionFromOve(
      { selectionLayer: { start: first.start, end: first.end - 1 }, caretPosition: null },
      length,
      topology,
    );
  }
  const second = spans[1];
  if (
    spans.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    first.end === length &&
    second.start === 0
  ) {
    // Reason: the surface reports an origin-crossing selection as its two arms;
    // the model refuses the wrap by name when the pair is rebuilt inverted.
    return selectionFromOve(
      { selectionLayer: { start: first.start, end: second.end - 1 }, caretPosition: null },
      length,
      topology,
    );
  }
  return {
    ok: false,
    code: "assembly.workspace.invalid-selection",
    message: `The gesture selected ${String(
      spans.length,
    )} disjoint regions; the workspace selects one region at a time`,
  };
}

/**
 * One readable base in the sequence view. `RowView` divides the measured row
 * into bases at this width and wraps the molecule into numbered rows; 11 px is
 * the fork's own legible sequence size.
 */
const SEQUENCE_CHAR_WIDTH = 11;
/** `RowView`'s side margin; the canvas border already insets the host. */
const SEQUENCE_MARGIN_WIDTH = 8;

interface WorkspaceFitState {
  readonly key: string;
  readonly circularScale: number;
  readonly linearHeight: number;
}

const WORKSPACE_FIT_INITIAL: WorkspaceFitState = {
  key: "",
  circularScale: 1,
  linearHeight: 0,
};

const WORKSPACE_SKIPPED_TAGS = new Set(["defs", "title", "desc", "clippath"]);
const WORKSPACE_DRAWN_CONTENT_TAGS = new Set([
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
const WORKSPACE_NON_CONTENT_ANCESTORS =
  ".veHiddenAxis, defs, clipPath, mask, symbol, pattern, linearGradient, radialGradient, marker";

function workspaceNodeRect(node: Element, origin: DOMRect): MapContentRect | null {
  if (node.classList.contains("veHiddenAxis") || node.closest(".veHiddenAxis") !== null) {
    return null;
  }
  if (WORKSPACE_SKIPPED_TAGS.has(node.tagName.toLowerCase())) return null;
  const box = node.getBoundingClientRect();
  if (!(box.width > 0.01 && box.height > 0.01)) return null;
  const style = window.getComputedStyle(node);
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

function isWorkspaceCircularContentNode(node: Element): boolean {
  if (!WORKSPACE_DRAWN_CONTENT_TAGS.has(node.tagName.toLowerCase())) return false;
  return node.closest(WORKSPACE_NON_CONTENT_ANCESTORS) === null;
}

function workspaceRects(
  root: Element,
  origin: DOMRect,
  selector: string,
): readonly MapContentRect[] {
  return [...root.querySelectorAll(selector)].flatMap((node) => {
    const rect = workspaceNodeRect(node, origin);
    return rect === null ? [] : [rect];
  });
}

function measuredWorkspaceTopInset(host: HTMLElement, view: Element): number {
  const hostBox = host.getBoundingClientRect();
  if (!(hostBox.height > 0)) return 0;
  let inset = 0;
  for (const control of view.querySelectorAll<HTMLElement>(".ove-slider")) {
    const box = control.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    if (box.bottom <= hostBox.top || box.top >= hostBox.bottom) continue;
    inset = Math.max(inset, box.bottom - hostBox.top + 2);
  }
  return Math.min(inset, hostBox.height * 0.35);
}

function measuredWorkspaceScale(
  host: HTMLElement,
  origin: DOMRect,
  width: number,
  height: number,
  appliedScale: number,
): number | null {
  const view = host.querySelector<HTMLElement>(".veCircularView");
  if (view === null) return null;
  const circularSvg = view.querySelector<HTMLElement>(".circularViewSvg");
  if (circularSvg === null) return null;
  const rects = [
    ...[...circularSvg.querySelectorAll("*")].filter(isWorkspaceCircularContentNode),
    ...view.querySelectorAll<HTMLElement>(
      ".veCircularViewMiddleOfVectorText, .veCircularViewTextWrapper",
    ),
  ].flatMap((node) => {
    const rect = workspaceNodeRect(node, origin);
    return rect === null ? [] : [rect];
  });
  const viewRect = view.getBoundingClientRect();
  const centerX = viewRect.left + viewRect.width / 2 - origin.left;
  const centerY = viewRect.top + viewRect.height / 2 - origin.top;
  const extents: CircularContentExtents = circularContentExtents(rects, centerX, centerY);
  const hasContent = extents.left + extents.right + extents.top + extents.bottom > 0;
  if (!hasContent) return null;
  return computeCircularFitScale(
    extents,
    {
      width,
      height,
      topInset: measuredWorkspaceTopInset(host, view),
      margin: 3,
    },
    appliedScale,
  );
}

function measuredWorkspaceLinearHeight(host: HTMLElement, origin: DOMRect): number | null {
  if (host.querySelector<HTMLElement>(".veLinearView") === null) return null;
  const rects = workspaceRects(host, origin, ".veLinearView *");
  const span = verticalContentSpan(rects);
  return span > 0 ? Math.max(span, verticalContentBottom(rects)) : null;
}

function useWorkspaceFit({
  hostRef,
  hostKey,
  displayStyle,
  enabled,
  measureKey,
}: {
  readonly hostRef: RefObject<HTMLDivElement>;
  readonly hostKey: string;
  readonly displayStyle: WorkspaceDisplayStyle;
  readonly enabled: boolean;
  readonly measureKey: string;
}): WorkspaceFitState {
  const [fit, setFit] = useState<WorkspaceFitState>({ ...WORKSPACE_FIT_INITIAL, key: measureKey });
  const appliedScaleRef = useRef(1);
  const effective = fit.key === measureKey ? fit : { ...WORKSPACE_FIT_INITIAL, key: measureKey };
  appliedScaleRef.current = displayStyle === "circular" ? effective.circularScale : 1;

  useLayoutEffect(() => {
    if (!enabled) return undefined;
    const host = hostRef.current;
    if (host === null) return undefined;
    let cancelled = false;
    let frame = 0;
    let attempts = 0;
    let apply: () => void = () => undefined;
    const retry = (): void => {
      if (attempts < 30) {
        attempts += 1;
        frame = window.requestAnimationFrame(() => {
          frame = 0;
          apply();
        });
      }
    };
    const applyCircular = (origin: DOMRect, width: number, height: number): void => {
      if (host.querySelector(".veCircularView .circularViewSvg.veHideLabels") !== null) return;
      const nextScale = measuredWorkspaceScale(
        host,
        origin,
        width,
        height,
        appliedScaleRef.current,
      );
      if (nextScale === null) {
        retry();
        return;
      }
      setFit((current) =>
        current.key === measureKey && Math.abs(current.circularScale - nextScale) < 0.005
          ? current
          : { ...current, key: measureKey, circularScale: nextScale },
      );
    };
    const applyLinear = (origin: DOMRect): void => {
      const span = measuredWorkspaceLinearHeight(host, origin);
      if (span === null) {
        retry();
        return;
      }
      setFit((current) =>
        current.key === measureKey && Math.abs(current.linearHeight - span) < 0.5
          ? current
          : { ...current, key: measureKey, linearHeight: span },
      );
    };
    apply = (): void => {
      if (cancelled) return;
      const origin = host.getBoundingClientRect();
      const width = Math.max(0, host.clientWidth);
      const height = Math.max(0, host.clientHeight);
      if (!(width > 0 && height > 0)) return;
      if (displayStyle === "circular") applyCircular(origin, width, height);
      else applyLinear(origin);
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
    const mutationsGuard = createCircularRotationGuard({
      isRotationChromeVisible: () => circularRotationChromeVisible(host),
      onDeferredFit: schedule,
    });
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
    const resizes = new ResizeObserver(scheduleLayoutChange);
    const themeObserver = new MutationObserver(scheduleLayoutChange);
    window.addEventListener("resize", scheduleLayoutChange);
    apply();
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
    return (): void => {
      cancelled = true;
      if (frame !== 0) window.cancelAnimationFrame(frame);
      mutationsGuard.dispose();
      mutations.disconnect();
      resizes.disconnect();
      themeObserver.disconnect();
      window.removeEventListener("resize", scheduleLayoutChange);
    };
  }, [displayStyle, enabled, hostKey, hostRef, measureKey]);

  return effective;
}

// eslint-disable-next-line complexity, project/cognitive-complexity -- one canvas mounts the read-only surface with measured fit, selection layers and site markers
function SelectableCanvas({
  sequenceData,
  view,
  display,
  mapEnzymes,
  sites,
  selectedSiteKeys,
  denseSiteLabelsHidden,
  selection,
  onGesture,
  onAnnotationClick,
  annotationVisibility,
  displayStyle,
  mountKey,
  markers,
  highlightGroups,
  onMarkerSelect,
  markerSelectionScope,
  fullOuterAnnotationLabels,
  annotationLabelVisibility,
  onRequiredHeight,
}: {
  readonly sequenceData: OveSequenceData;
  readonly view: "map" | "sequence";
  readonly display: MapDisplayOptions;
  readonly mapEnzymes: readonly string[];
  readonly sites: readonly StaticMapSite[];
  readonly selectedSiteKeys: readonly string[];
  readonly denseSiteLabelsHidden: boolean;
  readonly selection: Span | null;
  readonly onGesture: (gesture: AdapterSelection | null) => void;
  readonly onAnnotationClick: (gesture: ReadOnlyAnnotationGesture) => void;
  readonly annotationVisibility: WorkspaceAnnotationVisibility;
  readonly displayStyle: WorkspaceDisplayStyle;
  readonly mountKey: string;
  readonly markers: readonly StaticMapMarker[] | undefined;
  readonly highlightGroups: readonly StaticMapHighlightGroup[] | undefined;
  readonly onMarkerSelect: ((id: string) => void) | undefined;
  readonly markerSelectionScope: string | undefined;
  readonly fullOuterAnnotationLabels: boolean;
  /** Partial label override merged with the workspace's own dense-site rule. */
  readonly annotationLabelVisibility?: Readonly<Record<string, boolean>> | undefined;
  readonly onRequiredHeight?: ((height: number) => void) | undefined;
}): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useLayoutEffect(() => {
    const element = hostRef.current;
    if (element === null) return undefined;
    const measure = (): void => {
      // Reason: the host element is keyed by the mount identity, so a stray
      // observer callback for a detached predecessor must never resize this
      // mount to zero.
      if (element !== hostRef.current) return;
      const rect = element.getBoundingClientRect();
      setSize((current) =>
        Math.abs(current.width - rect.width) < 1 && Math.abs(current.height - rect.height) < 1
          ? current
          : { width: rect.width, height: rect.height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return (): void => {
      observer.disconnect();
    };
    // Reason: the host element is keyed by the mount identity; re-attaching the
    // observer on a key change keeps it on the live element.
  }, [mountKey]);

  const width = Math.max(0, Math.floor(size.width) - CANVAS_BORDER);
  const height = Math.max(0, Math.floor(size.height) - CANVAS_BORDER);
  const isRows = view === "sequence";
  const adapterSelection = workspaceSelectionToAdapter(selection);

  // Reason: the snapshot is the original projection, never a display copy. The
  // surface draws the linear copy for the rows and for a horizontal map, while
  // the gesture topology stays the molecule's own, so a wrapped selection is
  // still refused by name on a linear molecule. The display shape is fixed at
  // mount, which is why `mountKey` carries it.
  const length = sequenceData.size;
  const measureKey = [
    mountKey,
    view,
    displayStyle,
    display.showEnzymes,
    display.showFeatures,
    display.showPrimers,
    display.showTranslationsAndOrfs,
    display.showColors,
    display.showLocations,
    mapEnzymes.join(","),
    sites.map((site) => `${site.key}:${String(site.position)}`).join(","),
    selectedSiteKeys.join(","),
    (markers ?? [])
      .map(
        (marker) =>
          `${marker.id ?? ""}:${String(marker.position)}:${marker.label ?? ""}:${marker.priority ? "1" : "0"}`,
      )
      .join(","),
    (highlightGroups ?? [])
      .map(
        (group) =>
          `${group.className}:${group.spans.map((span) => `${String(span.start)}-${String(span.end)}`).join(",")}`,
      )
      .join(";"),
  ].join("|");
  const fit = useWorkspaceFit({
    hostRef,
    hostKey: mountKey,
    displayStyle,
    enabled: view === "map" && width > 0 && height > 0,
    measureKey,
  });
  const neededLinearHeight =
    view === "map" && displayStyle === "horizontal" && fit.linearHeight > 0
      ? fittedLinearHeight(0, fit.linearHeight, { padding: CANVAS_BORDER })
      : 0;
  const surfaceHeight = Math.max(height, neededLinearHeight);
  useLayoutEffect(() => {
    if (onRequiredHeight === undefined) return;
    if (!(neededLinearHeight > 0)) {
      onRequiredHeight(0);
      return;
    }
    const canvas = hostRef.current?.closest<HTMLElement>(".assembly-workspace__canvas") ?? null;
    const workspace = canvas?.closest<HTMLElement>(".assembly-workspace") ?? null;
    const chrome =
      canvas === null || workspace === null
        ? 0
        : Math.max(
            0,
            workspace.getBoundingClientRect().height - canvas.getBoundingClientRect().height,
          );
    onRequiredHeight(neededLinearHeight + chrome);
  }, [neededLinearHeight, onRequiredHeight]);
  const highlightLayers = useMemo(
    () => selectionLayersForHighlightGroups(highlightGroups, length),
    [highlightGroups, length],
  );
  const siteMarkers = useMemo(
    () => cutSiteMarkers(sites, selectedSiteKeys, length),
    [length, selectedSiteKeys, sites],
  );
  const markerLayers = useMemo(
    () =>
      selectionLayersForMarkers(markers, length, {
        onMarkerSelect,
        scope: `${mountKey}\u0000${markerSelectionScope ?? ""}`,
      }),
    [markers, length, onMarkerSelect, markerSelectionScope, mountKey],
  );
  const siteMarkerLayers = useMemo(
    () =>
      selectionLayersForMarkers(siteMarkers, length, {
        onMarkerSelect: undefined,
        scope: "",
      }).layers,
    [length, siteMarkers],
  );
  const selectionLayers = useMemo(
    () => [...highlightLayers, ...markerLayers.layers, ...siteMarkerLayers],
    [highlightLayers, markerLayers, siteMarkerLayers],
  );
  const denseLabelOverride =
    view === "map" && denseSiteLabelsHidden ? { cutsites: false } : undefined;
  const mergedLabelOverride = {
    ...(denseLabelOverride ?? {}),
    ...(annotationLabelVisibility ?? {}),
  };
  const labelOverride =
    Object.keys(mergedLabelOverride).length > 0 ? mergedLabelOverride : undefined;
  const markerInteractive = markerLayersAreInteractive(onMarkerSelect, markerLayers.lookup);
  const markerLookupRef = useRef<ReadonlyMap<string, string>>(markerLayers.lookup);
  const onMarkerSelectRef = useRef(onMarkerSelect);
  useLayoutEffect(() => {
    markerLookupRef.current = markerLayers.lookup;
    onMarkerSelectRef.current = onMarkerSelect;
  }, [markerLayers, onMarkerSelect]);
  useEffect(() => {
    const boundary = hostRef.current;
    if (!markerInteractive || boundary === null) return undefined;
    return attachMarkerActivation(
      boundary,
      () => markerLookupRef.current,
      (id) => {
        onMarkerSelectRef.current?.(id);
      },
    );
  }, [markerInteractive, mountKey]);
  useReadOnlySurfaceMount(
    hostRef,
    width > 0 && surfaceHeight > 0 ? mountKey : null,
    width > 0 && surfaceHeight > 0
      ? {
          surfaceId: mountKey,
          presentation: isRows ? "rows" : "map",
          sequenceData,
          width,
          height: surfaceHeight,
          orientation: displayStyle === "circular" ? "circular" : "linear",
          selection: adapterSelection,
          annotationVisibility,
          ...(labelOverride === undefined ? {} : { annotationLabelVisibility: labelOverride }),
          display,
          mapEnzymes,
          selectionLayers,
          ...(fullOuterAnnotationLabels ? { fullOuterAnnotationLabels: true } : {}),
          ...(isRows
            ? { rowCharWidth: SEQUENCE_CHAR_WIDTH, rowMarginWidth: SEQUENCE_MARGIN_WIDTH }
            : {}),
          onSelectionChange: onGesture,
          onAnnotationClick,
        }
      : null,
    {
      selection: adapterSelection,
      annotationVisibility,
      ...(labelOverride === undefined ? {} : { annotationLabelVisibility: labelOverride }),
      display,
      mapEnzymes,
      selectionLayers,
      width,
      height: surfaceHeight,
    },
  );

  // Reason: every mount key gets its own host element; a container that already
  // hosted a torn-down surface can swallow the next root's first commit.
  const hostStyle =
    displayStyle === "circular" && view === "map"
      ? ({ "--map-fit-scale": String(fit.circularScale) } as CSSProperties)
      : undefined;
  return (
    <>
      <div
        key={mountKey}
        className={
          markerInteractive
            ? "assembly-workspace__host assembly-workspace__host--markers"
            : "assembly-workspace__host"
        }
        ref={hostRef}
        style={hostStyle}
        data-workspace-fit-scale={fit.circularScale}
        data-workspace-linear-content-height={fit.linearHeight}
        data-site-count={sites.length}
        data-site-dense={denseSiteLabelsHidden ? "true" : "false"}
        data-site-marker-count={siteMarkers.length}
        data-selected-sites={selectedSiteKeys.join(",")}
      />
      {view === "map" ? (
        <MapMarkerCallouts
          markers={markers}
          siteMarkers={siteMarkers}
          length={length}
          shape={displayStyle === "circular" ? "circular" : "linear"}
          measureToken={`${String(fit.circularScale)}:${String(fit.linearHeight)}:${String(surfaceHeight)}`}
        />
      ) : null}
    </>
  );
}

/**
 * Opt-in content slot for a transient read-only detail that reuses the shared
 * view strip. The detail is bound to Sequence; choosing another view calls
 * `onExit` and navigates there.
 */
interface WorkspaceDetail {
  readonly content: JSX.Element;
  readonly onExit: () => void;
}

/**
 * One request to switch the shared workspace to a view. The sequence number
 * makes a repeated request for the same view observable; callers raise it from
 * an explicit action such as Focus sequence.
 */
export interface WorkspaceViewRequest {
  readonly view: WorkspaceView;
  readonly sequence: number;
}

export interface SelectableWorkspaceProps {
  /** The document to show; null renders the named empty state. */
  readonly document: MoleculeDocument | null;
  /** The dialog-owned selection; the workspace mirrors it into the view. */
  readonly selection: Span | null;
  readonly onSelectionChange: (span: Span | null) => void;
  /** A gesture that cannot become a core span, by the model's own code. */
  readonly onSelectionRefused: (code: string, message: string) => void;
  /** Enzyme-site rows from the science site search; empty disables the tab. */
  readonly sites: readonly WorkspaceRow[];
  /** The named reason the Enzymes view is unavailable, if it is. */
  readonly sitesReason: string | null;
  /** Caption for the strip, e.g. `Vector · GIBSON_VEC`. */
  readonly title: string;
  readonly testId: string;
  readonly minHeight?: number;
  /**
   * Opt-in read-only detail shown under the shared strip in place of the view
   * body; the Map canvas and its map-specific controls are not mounted.
   */
  readonly detail?: WorkspaceDetail | null | undefined;
  /** Styled highlight passes drawn in the selection channel on map and sequence. */
  readonly highlightGroups?: readonly StaticMapHighlightGroup[] | undefined;
  /** Point marks drawn in the selection channel; identified marks can be opened. */
  readonly markers?: readonly StaticMapMarker[] | undefined;
  /**
   * A pointer gesture on an identified marker. Present, those markers become
   * pointer targets through the adapter's marker activation; absent, every
   * marker stays a drawing.
   */
  readonly onMarkerSelect?: ((id: string) => void) | undefined;
  /** Stable extra scope for marker identities when documents/snapshots repeat. */
  readonly markerSelectionScope?: string | undefined;
  /** Opt a circular map into full outer annotation labels. */
  readonly fullOuterAnnotationLabels?: boolean | undefined;
  /** Explicitly selected/preparation site keys from the caller. */
  readonly selectedSiteKeys?: readonly string[] | undefined;
  /**
   * Stable keys of preparation cuts. They are drawn as preparation priority
   * (rank 0, not selected) and never added to the selected-site key list.
   */
  readonly preparationSiteKeys?: readonly string[] | undefined;
  /** Honest copy when there is no document to project. */
  readonly noDocumentReason?: string | undefined;
  /** Caller copy for empty Enzymes and Primers lists. */
  readonly sitesEmptyMessage?: string | undefined;
  readonly primersEmptyMessage?: string | undefined;
  /** Exact extra facts published as data attributes on the unwrapped canvas. */
  readonly canvasDataAttributes?: Readonly<Record<string, string | number>> | undefined;
  /** One explicit view switch request; a new sequence number applies it. */
  readonly viewRequest?: WorkspaceViewRequest | null | undefined;
  /** Hide the workspace view tabs when the host already owns one tab strip. */
  readonly hideViewTabs?: boolean | undefined;
  /** Hide the dense enzyme-site legend below the map (host may own that surface). */
  readonly showSiteLegend?: boolean | undefined;
  /** Hide the workspace title row when the host publishes its own identity. */
  readonly hideTitle?: boolean | undefined;
  /** Optional host content rendered inside the workspace root above the strip. */
  readonly header?: ReactNode | undefined;
  /** Optional host tabs/controls rendered first inside the workspace strip. */
  readonly stripLeading?: ReactNode | undefined;
  /** Optional host selection summary rendered inside the workspace strip. */
  readonly stripStatus?: { readonly testId: string; readonly text: string } | undefined;
  /**
   * Explicit restriction-enzyme names for the map layer. When supplied this
   * replaces the names derived from `sites`; absent keeps deriving them from
   * the row list.
   */
  readonly mapEnzymes?: readonly string[] | undefined;
  /**
   * Controlled map site occurrences for the marker/legend layer. When supplied
   * these exact occurrences replace the ones projected from `sites` rows.
   */
  readonly mapSites?: readonly StaticMapSite[] | undefined;
  /** Caller-owned site selection action; absent selects the matching site row. */
  readonly onSiteSelect?: ((key: string) => void) | undefined;
  /**
   * Partial annotation-label override merged over the adapter profile (for
   * example dense circular product maps suppressing primer labels).
   */
  readonly annotationLabelVisibility?: Readonly<Record<string, boolean>> | undefined;
  /** Host-specific Display item reasons replacing the workspace defaults. */
  readonly displayUnsupported?: Partial<Record<MapDisplayKey, string>> | undefined;
  /**
   * Session key for the view controls. Defaults to the document-derived source
   * key; a preview supplies its own key so its orientation/Display session is
   * independent of the same document's workspace session.
   */
  readonly controlsKey?: string | undefined;
  /** Controlled orientation override; otherwise the session's own choice. */
  readonly orientationOverride?: MapOrientation | undefined;
  /** Controlled Display override; otherwise the session's own checks. */
  readonly displayOverride?: MapDisplayOptions | undefined;
}

function documentKeyOf(
  document: SelectableWorkspaceProps["document"],
  view: WorkspaceView,
): string {
  if (document === null) return "none";
  return `${document.documentId}:${String(document.revision)}:${view}`;
}

function documentIdAttribute(document: SelectableWorkspaceProps["document"]): string {
  return document?.documentId ?? "";
}

function revisionAttribute(document: SelectableWorkspaceProps["document"]): string {
  return document === null ? "" : String(document.revision);
}

function selectedKind(selection: Span | null): string {
  return selection?.kind ?? "none";
}

function selectedStart(selection: Span | null): number | "" {
  return selection?.start ?? "";
}

function selectedEnd(selection: Span | null): number | "" {
  return selection?.end ?? "";
}

function tabClassName(active: boolean): string {
  return active
    ? "assembly-workspace__view assembly-workspace__view--active"
    : "assembly-workspace__view";
}

function tabCount(id: WorkspaceView, sitesCount: number, primerCount: number): string {
  if (id === "enzymes" && sitesCount > 0) return ` (${String(sitesCount)})`;
  if (id === "primers" && primerCount > 0) return ` (${String(primerCount)})`;
  return "";
}

interface WorkspaceViewEntry {
  readonly id: WorkspaceView;
  readonly label: string;
  readonly disabled: boolean;
  readonly reason: string | null;
}

function WorkspaceTabs({
  view,
  views,
  sitesCount,
  primerCount,
  onSelect,
  testId,
}: {
  readonly view: WorkspaceView;
  readonly views: readonly WorkspaceViewEntry[];
  readonly sitesCount: number;
  readonly primerCount: number;
  readonly onSelect: (id: WorkspaceView) => void;
  readonly testId: string;
}): JSX.Element {
  const moveFocus = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"] as const;
    if (!keys.includes(event.key as (typeof keys)[number])) return;
    event.preventDefault();
    const enabled = views.filter((entry) => !entry.disabled);
    if (enabled.length === 0) return;
    const current = Math.max(
      0,
      enabled.findIndex((entry) => entry.id === view),
    );
    let index: number;
    if (event.key === "Home") index = 0;
    else if (event.key === "End") index = enabled.length - 1;
    else {
      const step = event.key === "ArrowRight" ? 1 : -1;
      index = (current + step + enabled.length) % enabled.length;
    }
    const target = enabled[index];
    if (target === undefined) return;
    onSelect(target.id);
    event.currentTarget
      .querySelector<HTMLButtonElement>(`[data-testid="${testId}-${target.id}"]`)
      ?.focus();
  };

  return (
    <div
      className="assembly-workspace__views"
      role="tablist"
      aria-label="Assembly DNA views"
      onKeyDown={moveFocus}
    >
      {views.map((entry) => (
        <button
          key={entry.id}
          type="button"
          role="tab"
          aria-selected={view === entry.id}
          tabIndex={view === entry.id ? 0 : -1}
          className={tabClassName(view === entry.id)}
          disabled={entry.disabled}
          {...(entry.reason === null ? {} : { title: entry.reason })}
          onClick={() => {
            if (entry.disabled) return;
            onSelect(entry.id);
          }}
          data-testid={`${testId}-${entry.id}`}
        >
          {entry.label}
          {tabCount(entry.id, sitesCount, primerCount)}
        </button>
      ))}
    </div>
  );
}

/** The site legend action: caller-owned, row-backed, or sensibly inert. */
function siteSelectionAction(
  explicitOnSiteSelect: ((key: string) => void) | undefined,
  sites: readonly WorkspaceRow[],
  pickRow: (row: WorkspaceRow) => void,
): ((key: string) => void) | undefined {
  if (explicitOnSiteSelect !== undefined) return explicitOnSiteSelect;
  if (sites.length === 0) return undefined;
  return (key: string): void => {
    const row = sites.find((entry) => entry.key === key);
    if (row !== undefined) pickRow(row);
  };
}

function WorkspaceRowList({
  rows,
  testId,
  prefix,
  onPick,
}: {
  readonly rows: readonly WorkspaceRow[];
  readonly testId: string;
  readonly prefix: string;
  readonly onPick: (row: WorkspaceRow) => void;
}): JSX.Element {
  return (
    <ul className="assembly-workspace__rows" data-testid={`${testId}-${prefix}-list`}>
      {rows.map((row) => (
        <li key={row.key}>
          <button
            type="button"
            className="assembly-workspace__row"
            onClick={() => {
              onPick(row);
            }}
            data-testid={`${testId}-${prefix}-${row.key}`}
          >
            <span className="assembly-workspace__row-label">{row.label}</span>
            <span className="assembly-workspace__row-detail">{row.detail}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

// eslint-disable-next-line complexity -- one body renders the shared list, map, dense site legend and refusal states without a second workspace
function WorkspaceBody({
  projection,
  activeViewId,
  sites,
  primers,
  view,
  documentKey,
  selection,
  onGesture,
  onAnnotationClick,
  onPick,
  testId,
  displayStyle,
  display,
  mapEnzymes,
  mapSites,
  selectedSiteKeys,
  denseSites,
  onSiteSelect,
  onRequiredHeight,
  fitToken,
  focusToken,
  markers,
  highlightGroups,
  onMarkerSelect,
  markerSelectionScope,
  fullOuterAnnotationLabels,
  annotationLabelVisibility,
  canvasDataAttributes,
  showSiteLegend,
  sitesEmptyMessage,
  primersEmptyMessage,
}: {
  readonly projection: ReturnType<typeof projectWorkspaceDocument>;
  readonly activeViewId: WorkspaceView | undefined;
  readonly sites: readonly WorkspaceRow[];
  readonly primers: readonly WorkspaceRow[];
  readonly view: WorkspaceView;
  readonly documentKey: string;
  readonly selection: Span | null;
  readonly onGesture: (gesture: AdapterSelection | null) => void;
  readonly onAnnotationClick: (gesture: ReadOnlyAnnotationGesture) => void;
  readonly onPick: (row: WorkspaceRow) => void;
  readonly testId: string;
  readonly displayStyle: WorkspaceDisplayStyle;
  readonly display: MapDisplayOptions;
  readonly mapEnzymes: readonly string[];
  readonly mapSites: readonly StaticMapSite[];
  readonly selectedSiteKeys: readonly string[];
  readonly denseSites: boolean;
  readonly onSiteSelect: ((key: string) => void) | undefined;
  readonly onRequiredHeight: ((height: number) => void) | undefined;
  readonly fitToken: number;
  readonly focusToken: number;
  readonly markers: readonly StaticMapMarker[] | undefined;
  readonly highlightGroups: readonly StaticMapHighlightGroup[] | undefined;
  readonly onMarkerSelect: ((id: string) => void) | undefined;
  readonly markerSelectionScope: string | undefined;
  readonly fullOuterAnnotationLabels: boolean;
  readonly annotationLabelVisibility?: Readonly<Record<string, boolean>> | undefined;
  readonly canvasDataAttributes?: Readonly<Record<string, string | number>> | undefined;
  readonly showSiteLegend: boolean;
  readonly sitesEmptyMessage: string | undefined;
  readonly primersEmptyMessage: string | undefined;
}): JSX.Element {
  if (!projection.ok) {
    return (
      <p
        className="assembly-workspace__refusal"
        role="status"
        data-testid={`${testId}-empty`}
        data-refusal-code={projection.code}
      >
        {projection.reason}
      </p>
    );
  }
  if (activeViewId === "enzymes") {
    if (sites.length === 0) {
      return (
        <p className="assembly-workspace__refusal" data-testid={`${testId}-enzymes-empty`}>
          {sitesEmptyMessage ?? "No cut sites for the chosen enzymes on this document"}
        </p>
      );
    }
    return <WorkspaceRowList rows={sites} testId={testId} prefix="enzyme" onPick={onPick} />;
  }
  if (activeViewId === "primers") {
    if (primers.length === 0) {
      return (
        <p className="assembly-workspace__refusal" data-testid={`${testId}-primers-empty`}>
          {primersEmptyMessage ?? "This document has no primers"}
        </p>
      );
    }
    return <WorkspaceRowList rows={primers} testId={testId} prefix="primer" onPick={onPick} />;
  }
  const length = projection.sequenceData.size;
  const markerPositions = validMarkerPositions(markers, length);
  const highlightRanges = highlightRangesForGroups(highlightGroups, length).length;
  const highlightSpans = (highlightGroups ?? [])
    .flatMap((group) => group.spans)
    .map((span) => `${String(span.start)}-${String(span.end)}`)
    .join(",");
  const highlightData = {
    "data-group-count": highlightGroups?.length ?? 0,
    "data-highlight-ranges": highlightRanges,
    "data-highlight-spans": highlightSpans,
    "data-marker-count": markers?.length ?? 0,
    "data-marker-positions": markerPositions.join(","),
    "data-feature-count": projection.sequenceData.features.length,
    "data-primer-count": projection.sequenceData.primers.length,
  };
  const canvasCompatData = Object.fromEntries(
    Object.entries(canvasDataAttributes ?? {}).flatMap(([key, value]) => {
      const name = key.startsWith("data-") ? key : `data-${key}`;
      if (!/^data-[a-z0-9-]+$/u.test(name)) return [];
      return [[name, value] as const];
    }),
  );
  return (
    <>
      <div
        className="assembly-workspace__canvas"
        data-testid={`${testId}-canvas`}
        {...highlightData}
        {...canvasCompatData}
        data-workspace-view={view}
        data-workspace-topology={projection.sequenceData.circular ? "circular" : "linear"}
        data-workspace-length={length}
        data-site-count={mapSites.length}
        data-site-dense={denseSites ? "true" : "false"}
        data-selected-sites={selectedSiteKeys.join(",")}
      >
        <SelectableCanvas
          // Reason: the key remounts the one pinned OVE surface when the document,
          // the view, Fit, the display shape or the label profile changes; those
          // are exactly the inputs the surface fixes at mount.
          mountKey={`${readOnlyMountIdentity(`${documentKey}:fit-${String(fitToken)}:${displayStyle}:focus-${String(focusToken)}`, projection.sequenceData)}${
            fullOuterAnnotationLabels ? ":outer-labels" : ""
          }`}
          sequenceData={projection.sequenceData}
          view={view === "sequence" ? "sequence" : "map"}
          display={display}
          mapEnzymes={mapEnzymes}
          sites={mapSites}
          selectedSiteKeys={selectedSiteKeys}
          denseSiteLabelsHidden={view === "map" && denseSites}
          selection={selection}
          onGesture={onGesture}
          onAnnotationClick={onAnnotationClick}
          annotationVisibility={workspaceDisplayVisibility(
            view === "sequence" ? "sequence" : "map",
            display,
            { hasEnzymes: mapEnzymes.length > 0 },
          )}
          displayStyle={displayStyle}
          markers={markers}
          highlightGroups={highlightGroups}
          onMarkerSelect={onMarkerSelect}
          markerSelectionScope={markerSelectionScope}
          fullOuterAnnotationLabels={fullOuterAnnotationLabels}
          annotationLabelVisibility={annotationLabelVisibility}
          onRequiredHeight={onRequiredHeight}
        />
      </div>
      {view === "map" && showSiteLegend ? (
        <MapSiteLegend
          sites={mapSites}
          selectedSiteKeys={selectedSiteKeys}
          onSiteSelect={onSiteSelect}
          testId={testId}
        />
      ) : null}
    </>
  );
}

// eslint-disable-next-line complexity -- GX wave: One canonical OVE workspace selects view, layers and selection readout; it must remain a single renderer.
export function SelectableWorkspace({
  document,
  selection,
  onSelectionChange,
  onSelectionRefused,
  sites,
  sitesReason,
  title,
  testId,
  minHeight = SELECTABLE_WORKSPACE_MIN_HEIGHT,
  detail = null,
  highlightGroups,
  markers,
  onMarkerSelect,
  markerSelectionScope,
  fullOuterAnnotationLabels = false,
  selectedSiteKeys: explicitSelectedSiteKeys,
  preparationSiteKeys,
  noDocumentReason,
  sitesEmptyMessage,
  primersEmptyMessage,
  viewRequest = null,
  hideViewTabs = false,
  showSiteLegend = true,
  hideTitle = false,
  header,
  stripLeading,
  stripStatus,
  mapEnzymes: explicitMapEnzymes,
  mapSites: explicitMapSites,
  onSiteSelect: explicitOnSiteSelect,
  annotationLabelVisibility,
  controlsKey,
  orientationOverride,
  displayOverride,
  displayUnsupported,
  canvasDataAttributes,
}: SelectableWorkspaceProps): JSX.Element {
  const sourceKey = workspaceSourceKey(document, testId);
  const displayKey = workspaceDisplayKey(document, sourceKey);
  const sessionKey = controlsKey ?? sourceKey;
  const sessionDisplayKey = controlsKey ?? displayKey;
  const [controls, updateControls] = useViewerControls(
    sessionKey,
    workspaceTopology(document),
    sessionDisplayKey,
  );
  const resolvedOrientation = orientationOverride ?? controls.orientation;
  const resolvedDisplay = displayOverride ?? controls.display;
  const mapEnzymes = useMemo(
    () => explicitMapEnzymes ?? workspaceEnzymeNames(sites),
    [explicitMapEnzymes, sites],
  );
  const mapSites = useMemo(
    () => explicitMapSites ?? workspaceMapSites(sites, preparationSiteKeys),
    [explicitMapSites, preparationSiteKeys, sites],
  );
  const denseSites = useMemo(
    () =>
      explicitMapSites === undefined
        ? workspaceHasDenseSites(sites)
        : isDenseSiteSet(explicitMapSites),
    [explicitMapSites, sites],
  );
  const selectedSiteKeys = workspaceSelectedSiteKeys(sites, selection, explicitSelectedSiteKeys);
  const enzymesReason = workspaceEnzymeReason(sites, sitesReason);
  const [view, setView] = useState<WorkspaceView>(() => storedWorkspaceView(sourceKey));
  const [notice, setNotice] = useState<string | null>(null);
  const [fitToken, setFitToken] = useState(0);
  const [viewRequestToken, setViewRequestToken] = useState(0);
  const [fitMinHeight, setFitMinHeight] = useState(0);
  const previousSourceKey = useRef(sourceKey);
  useEffect(() => {
    if (previousSourceKey.current === sourceKey) return;
    previousSourceKey.current = sourceKey;
    setView(storedWorkspaceView(sourceKey));
    setNotice(null);
  }, [sourceKey]);
  const detailActive = detail !== null;
  // Reason: the detail is its own transient Sequence view; opening it parks
  // the normal workspace on Map so Back returns to the default, while a tab
  // selection below overrides the parked view before closing the detail.
  useEffect(() => {
    if (detailActive) setView("map");
  }, [detailActive]);
  const activeViewId: WorkspaceView = detailActive ? "sequence" : hideViewTabs ? "map" : view;
  const layer = workspaceLayerFromDisplay(resolvedDisplay);
  const projection = useMemo(
    () => projectWorkspaceDocument(document, testId, noDocumentReason),
    [document, testId, noDocumentReason],
  );
  const chosenDisplayStyle = displayStyleForOrientation(resolvedOrientation);
  const displayStyle = effectiveDisplayStyle(
    projection.ok ? projection.sequenceData : null,
    chosenDisplayStyle,
  );
  const linearSource = projection.ok && !projection.sequenceData.circular;
  const rows = useMemo(
    () => workspaceRows(projection.ok ? projection.sequenceData : null),
    [projection],
  );
  const markerPositions = projection.ok
    ? validMarkerPositions(markers, projection.sequenceData.size)
    : [];
  const markerPositionsAttribute = markerPositions.map((position) => String(position)).join(",");

  const documentKey = documentKeyOf(document, activeViewId);

  const requestSequence = viewRequest?.sequence ?? null;
  const requestView = viewRequest?.view ?? null;
  const appliedViewRequest = useRef<number | null>(null);
  useEffect(() => {
    if (requestSequence === null || requestView === null) return;
    if (appliedViewRequest.current === requestSequence) return;
    appliedViewRequest.current = requestSequence;
    if (detail !== null) {
      if (requestView === "sequence") return;
      detail.onExit();
    }
    setView(requestView);
    setViewRequestToken(requestSequence);
    WORKSPACE_VIEW_SESSION.set(sourceKey, requestView);
    setNotice(null);
  }, [requestSequence, requestView, detail, sourceKey]);

  const applyOutcome = (outcome: WorkspaceSelectionOutcome): void => {
    if (!outcome.ok) {
      setNotice(`${outcome.code}: ${outcome.message}`);
      onSelectionRefused(outcome.code, outcome.message);
      return;
    }
    setNotice(null);
    onSelectionChange(outcome.span);
  };

  const handleGesture = (gesture: AdapterSelection | null): void => {
    if (!projection.ok) return;
    applyOutcome(
      workspaceSpanFromGesture(
        gesture,
        projection.sequenceData.size,
        projection.sequenceData.circular ? "circular" : "linear",
      ),
    );
  };

  // Reason: the surface consumes an annotation click and reports its canonical
  // span or stable id, so it can never clobber the selection itself. A contiguous
  // annotation selects its span through the same model pipeline as a drag; a
  // joined or origin-crossing one has no single span, so its id resolves against
  // the projection and the model turns the feature's outer pair into the span or
  // the named wrap refusal. An id the projection does not carry is a no-op.
  const handleAnnotationClick = (gesture: ReadOnlyAnnotationGesture): void => {
    if (!projection.ok) return;
    const span = gesture.span;
    if (span !== null) {
      handleGesture({ kind: "ranges", spans: [span] });
      return;
    }
    const annotationId = gesture.annotationId;
    if (annotationId === null) return;
    const feature = projection.sequenceData.features.find((entry) => entry.id === annotationId);
    if (feature === undefined) return;
    applyOutcome(
      selectionFromOve(
        { selectionLayer: { start: feature.start, end: feature.end }, caretPosition: null },
        projection.sequenceData.size,
        projection.sequenceData.circular ? "circular" : "linear",
      ),
    );
  };

  const pickRow = (row: WorkspaceRow): void => {
    setNotice(null);
    onSelectionChange({ kind: "range", start: row.span.start, end: row.span.end });
  };
  const selectSite = siteSelectionAction(explicitOnSiteSelect, sites, pickRow);

  const selectView = (id: WorkspaceView): void => {
    if (detail !== null) {
      if (id === "sequence") return;
      detail.onExit();
    }
    setView(id);
    WORKSPACE_VIEW_SESSION.set(sourceKey, id);
    setNotice(null);
  };

  const views: readonly WorkspaceViewEntry[] = [
    { id: "map", label: "Map", disabled: false, reason: null },
    { id: "sequence", label: "Sequence", disabled: false, reason: null },
    {
      id: "enzymes",
      label: "Enzymes",
      disabled: sitesReason !== null,
      reason: sitesReason,
    },
    { id: "primers", label: "Primers", disabled: false, reason: null },
  ];
  const activeView = views.find((entry) => entry.id === activeViewId) ?? views[0];
  const layerEntries = workspaceDisplayEntries(resolvedDisplay, activeViewId, {
    hasEnzymes: mapEnzymes.length > 0,
    enzymesReason,
  }).map((entry) => {
    const reason = displayUnsupported?.[entry.key];
    return reason === undefined ? entry : { ...entry, unsupportedReason: reason };
  });

  return (
    <div
      className="assembly-workspace"
      data-testid={testId}
      data-document-id={documentIdAttribute(document)}
      data-revision={revisionAttribute(document)}
      data-view={activeViewId}
      data-display-style={displayStyle}
      data-display-layer={layer}
      data-display-features={booleanAttribute(resolvedDisplay.showFeatures)}
      data-display-primers={booleanAttribute(resolvedDisplay.showPrimers)}
      data-display-translations={booleanAttribute(resolvedDisplay.showTranslationsAndOrfs)}
      data-display-enzymes={booleanAttribute(resolvedDisplay.showEnzymes)}
      data-display-colors={booleanAttribute(resolvedDisplay.showColors)}
      data-display-locations={booleanAttribute(resolvedDisplay.showLocations)}
      data-fit-count={fitToken}
      data-selected-kind={selectedKind(selection)}
      data-selected-start={selectedStart(selection)}
      data-selected-end={selectedEnd(selection)}
      data-selected-text={describeWorkspaceSelection(selection)}
      data-marker-count={markers?.length ?? 0}
      data-marker-positions={markerPositionsAttribute}
      data-group-count={highlightGroups?.length ?? 0}
      data-site-count={mapSites.length}
      data-site-dense={denseSites ? "true" : "false"}
      data-selected-sites={selectedSiteKeys.join(",")}
      style={{ minHeight: `${String(Math.max(minHeight, fitMinHeight))}px` }}
    >
      {header}
      <div className="assembly-workspace__strip">
        {stripLeading}
        {hideViewTabs ? null : (
          <WorkspaceTabs
            view={activeViewId}
            views={views}
            sitesCount={sites.length}
            primerCount={rows.primers.length}
            onSelect={selectView}
            testId={testId}
          />
        )}
        {hideTitle ? null : (
          <span className="assembly-workspace__title" title={title} data-testid={`${testId}-title`}>
            {title}
          </span>
        )}
        {stripStatus === undefined ? null : (
          <span className="assembly-workspace__selection" data-testid={stripStatus.testId}>
            {stripStatus.text}
          </span>
        )}
        {detail === null && (activeViewId === "map" || activeViewId === "sequence") ? (
          <ViewerWorkspaceToolbar
            displayStyle={displayStyle}
            linearSource={linearSource}
            layerEntries={layerEntries}
            view={activeViewId}
            testIdPrefix={testId}
            fitTitle={
              activeViewId === "map" ? "Fit map to the canvas" : "Fit sequence to the canvas"
            }
            onFit={() => {
              setFitToken((current) => current + 1);
            }}
            onOrientation={(orientation) => {
              updateControls({ orientation });
            }}
            onChooseLayer={(entry) => {
              updateControls({
                display: toggleDisplayOption(resolvedDisplay, entry.key),
              });
            }}
          />
        ) : null}
        {/* Same readout as the validation pane's sentence: only worth a second
         * place once there is a selection to name. */}
        {selection !== null && (
          <span className="assembly-workspace__selection" data-testid={`${testId}-selection`}>
            {describeWorkspaceSelection(selection)}
          </span>
        )}
      </div>
      {detail !== null ? (
        detail.content
      ) : (
        <>
          {sitesReason !== null && activeView?.id === "enzymes" && (
            <p
              className="assembly-workspace__reason"
              data-testid={`${testId}-enzymes-reason`}
              data-reason-code="assembly.workspace.no-enzyme-selection"
            >
              Enzymes unavailable: {sitesReason}
            </p>
          )}
          {notice !== null && (
            <p className="assembly-workspace__notice" role="alert" data-testid={`${testId}-notice`}>
              {notice}
            </p>
          )}

          <WorkspaceBody
            projection={projection}
            activeViewId={activeView?.id}
            sites={sites}
            primers={rows.primers}
            view={activeViewId}
            documentKey={documentKey}
            selection={selection}
            onGesture={handleGesture}
            onAnnotationClick={handleAnnotationClick}
            onPick={pickRow}
            testId={testId}
            displayStyle={displayStyle}
            display={resolvedDisplay}
            mapEnzymes={mapEnzymes}
            mapSites={mapSites}
            selectedSiteKeys={selectedSiteKeys}
            denseSites={denseSites}
            onSiteSelect={selectSite}
            onRequiredHeight={setFitMinHeight}
            fitToken={fitToken}
            focusToken={viewRequestToken}
            markers={markers}
            highlightGroups={highlightGroups}
            onMarkerSelect={onMarkerSelect}
            markerSelectionScope={markerSelectionScope}
            fullOuterAnnotationLabels={fullOuterAnnotationLabels}
            annotationLabelVisibility={annotationLabelVisibility}
            canvasDataAttributes={canvasDataAttributes}
            showSiteLegend={showSiteLegend}
            sitesEmptyMessage={sitesEmptyMessage}
            primersEmptyMessage={primersEmptyMessage}
          />
        </>
      )}
    </div>
  );
}
