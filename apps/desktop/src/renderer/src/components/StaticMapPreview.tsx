/**
 * Read-only, static map of one projected document.
 *
 * This is the recipe the assembly preview established, extracted so the
 * graphical History view can draw ancestor maps without a workspace session:
 * the adapter's passive read-only surface (`mountReadOnlySurface` through
 * `useReadOnlySurfaceMount`) over a throwaway projection, `pointer-events:
 * none` (styles.css) so nothing here is draggable or focusable, one
 * `role="img"` with the document's name, and a `ResizeObserver` measured width
 * so the view fits its panel at every window size. The surface draws the
 * display copy of the snapshot; `projectDocument` sets `circular` from
 * `document.topology` and the preview's orientation override is applied to the
 * snapshot itself. Nothing here draws a map.
 *
 * A non-DNA document is refused by name: the adapter projection is DNA-only,
 * and inventing a map for another molecule would be a guessed document.
 */
import {
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type ReactNode,
  type RefObject,
} from "react";
import type { MoleculeDocument } from "@slapgene/core";
import {
  AdapterDocumentError,
  DEFAULT_MAP_DISPLAY,
  DEFAULT_VIEW_OPTIONS,
  attachMarkerActivation,
  inclusiveRangesForSpans,
  panelGeometry,
  projectDocument,
  type DocumentProjectionSnapshot,
  type MapDisplayKey,
  type MapDisplayOptions,
  type MapOrientation,
  type OveInclusiveRange,
  type OveSequenceData,
  type ReadOnlySurfaceOptions,
  type ReadOnlySurfaceUpdate,
} from "@slapgene/ove-adapter";

import { useReadOnlySurfaceMount, readOnlyMountIdentity } from "./read-only-mount";

import { MapMarkerCallouts, MapSiteLegend } from "./map-marker-callouts";
import {
  circularContentExtents,
  computeCircularFitScale,
  fittedLinearHeight,
  layoutRectFromVisual,
  previewFitEnabled,
  staticMapLabelPresentation,
  unscaledVisualMeasurement,
  verticalContentBottom,
  verticalContentSpan,
  visibleAxisLabelIndices,
  visualTransformScale,
  type CircularContentExtents,
  type MapContentRect,
} from "./static-map-label";
import {
  circularRotationChromeVisible,
  createCircularRotationGuard,
} from "./circular-rotation-guard";
import {
  cutSiteMarkers,
  isDenseSiteSet,
  markerInteractionEnabled,
  selectionLayersForHighlightGroups,
  selectionLayersForMarkers,
  type StaticMapHighlightGroup,
  type StaticMapHighlightSpan,
  type StaticMapMarker,
  type StaticMapSite,
} from "./map-selection-layers";

import "./static-map-marker-activation.css";
import "./viewer-map.css";

/** The canvas border is 1 px each side; the view fits inside it. */
const PREVIEW_CANVAS_BORDER = 2;
/** Whole-molecule maps need room for their labels; a linear part needs a strip. */
export const STATIC_MAP_CIRCULAR_HEIGHT = 220;
export const STATIC_MAP_LINEAR_HEIGHT = 128;

/** Named codes a caller may render as a refusal instead of a map. */
export type StaticMapRefusalCode = "static-map.non-dna" | "static-map.projection-failed";

export type StaticMapProjection =
  | { readonly ok: true; readonly sequenceData: OveSequenceData }
  | {
      readonly ok: false;
      readonly code: StaticMapRefusalCode;
      readonly reason: string;
    };

const EMPTY_ENZYME_SELECTION: readonly string[] = Object.freeze([]);

/** Capabilities the preview actually draws, so its Display menu stays truthful. */
interface StaticPreviewCapabilities {
  /** The adapter panel the preview presentation is based on. */
  readonly panel?: "circular" | "rail" | undefined;
  /** Caller-supplied enzyme names; absent or empty draws no restriction sites. */
  readonly mapEnzymes?: readonly string[] | undefined;
  /** A host whose CSS hides ruler numbers reports Locations unavailable. */
  readonly hideLocations?: boolean | undefined;
}

function previewHasEnzymes(capabilities: StaticPreviewCapabilities): boolean {
  return (capabilities.mapEnzymes?.length ?? 0) > 0;
}

/**
 * The preview's visibility record under the shared Display checks, derived
 * from the adapter's panel geometry instead of a duplicated key table.
 *
 * Features and primers are the fork's real map layers. Enzyme sites exist only
 * when the caller supplies real enzyme names (never an implicit all-enzyme
 * search). A static map hides the sequence row and has no ORF search, so the
 * base-colour and ORF layers stay off even when a Display check asks for them.
 */
export function previewAnnotationVisibility(
  display: MapDisplayOptions = DEFAULT_MAP_DISPLAY,
  capabilities: StaticPreviewCapabilities = {},
): Readonly<Record<string, boolean>> {
  const panel = capabilities.panel ?? "circular";
  const geometry = panelGeometry(panel, DEFAULT_VIEW_OPTIONS, display).annotationVisibility;
  return {
    ...geometry,
    features: geometry["features"] === true && display.showFeatures,
    primers: geometry["primers"] === true && display.showPrimers,
    cutsites: previewHasEnzymes(capabilities) && geometry["cutsites"] === true,
    cutsitesInSequence: false,
    translations: false,
    orfs: false,
    dnaColors: false,
    sequence: false,
    reverseSequence: false,
    fivePrimeThreePrimeHints: false,
    warnings: false,
    axis: geometry["axis"] === true,
    axisNumbers: capabilities.hideLocations === true ? false : display.showLocations,
  };
}

/**
 * The preview's label record under the shared Display checks, including a
 * caller's partial label suppression. It is passed on the initial mount and on
 * every update so a label change reaches an existing read-only mount.
 */
export function previewAnnotationLabelVisibility(
  display: MapDisplayOptions = DEFAULT_MAP_DISPLAY,
  annotationLabelVisibility?: Readonly<Record<string, boolean>>,
  capabilities: StaticPreviewCapabilities = {},
): Readonly<Record<string, boolean>> {
  const panel = capabilities.panel ?? "circular";
  const geometry = panelGeometry(panel, DEFAULT_VIEW_OPTIONS, display).annotationLabelVisibility;
  const merged = { ...geometry, ...(annotationLabelVisibility ?? {}) };
  return {
    ...merged,
    features: display.showFeatures && merged["features"] === true,
    primers: display.showPrimers && merged["primers"] === true,
    cutsites: previewHasEnzymes(capabilities) && display.showEnzymes && merged["cutsites"] === true,
  };
}

const ASSEMBLY_PREVIEW_LOCATIONS_REASON =
  "This preview hides the ruler numbers so its feature arcs stay readable; the main map shows them.";

/**
 * The Display checks a static preview cannot honour, with the reason the menu
 * shows.
 *
 * Without an explicit enzyme selection the preview draws no restriction sites.
 * It hides the sequence row and has no ORF search, so the fork's base-colour
 * and ORF layers have nothing to draw either. Features and primers are real
 * layers and follow the shared checks.
 */
export const STATIC_PREVIEW_UNSUPPORTED_DISPLAY: Partial<Record<MapDisplayKey, string>> =
  Object.freeze({
    enzymes:
      "This preview has no enzyme selection, so it draws no restriction sites to show or hide.",
    translationsAndOrfs:
      "This preview does not search for ORFs, so it draws no ORF arcs to show or hide.",
    colors:
      "This preview does not draw the sequence row, so it has no base colours to show or hide.",
  });

/**
 * The assembly preview's own extra disabled item. `.assembly-preview` hides
 * every ruler number so an arbitrary feature fill cannot take the axis text
 * below WCAG contrast, so a live Locations check would draw nothing there.
 */
export const ASSEMBLY_PREVIEW_UNSUPPORTED_DISPLAY: Partial<Record<MapDisplayKey, string>> =
  Object.freeze({
    ...STATIC_PREVIEW_UNSUPPORTED_DISPLAY,
    locations: ASSEMBLY_PREVIEW_LOCATIONS_REASON,
  });

/**
 * Host-specific Display reasons built from the preview's real capabilities:
 * a supplied non-empty enzyme set makes Enzymes live, while an absent or empty
 * one keeps its named reason.
 */
export function staticPreviewUnsupportedDisplay(
  options: {
    readonly hasEnzymes?: boolean | undefined;
    readonly enzymesReason?: string | undefined;
    readonly hideLocations?: boolean | undefined;
  } = {},
): Partial<Record<MapDisplayKey, string>> {
  const unsupported: Partial<Record<MapDisplayKey, string>> = {
    ...STATIC_PREVIEW_UNSUPPORTED_DISPLAY,
  };
  if (options.hasEnzymes === true) {
    delete unsupported.enzymes;
  } else if (options.enzymesReason !== undefined && options.enzymesReason !== "") {
    unsupported.enzymes = options.enzymesReason;
  }
  if (options.hideLocations === true) unsupported.locations = ASSEMBLY_PREVIEW_LOCATIONS_REASON;
  return unsupported;
}

/**
 * The dimensions the OVE surface receives. A circular map is fitted inside the
 * smaller available side as a square so the fork's ring and label geometry
 * cannot be stretched by a wide pane; a linear map keeps its full width.
 */
function previewSurfaceDimensions(
  shape: "circular" | "linear",
  availableWidth: number,
  availableHeight: number,
): { readonly width: number; readonly height: number } {
  const width = Math.max(0, Math.floor(availableWidth));
  const height = Math.max(0, Math.floor(availableHeight));
  if (shape !== "circular") return { width, height };
  const side = Math.min(width, height);
  return { width: side, height: side };
}

/**
 * Draw a static map in the chosen orientation. `SimpleCircularOrLinearView`
 * picks CircularView from `sequenceData.circular`, so the override is a copy of
 * the projected data with that one flag set; the residues and annotations are
 * untouched.
 */
export function applyPreviewOrientation(
  sequenceData: OveSequenceData,
  orientation?: MapOrientation,
): OveSequenceData {
  if (orientation === undefined) return sequenceData;
  const circular = orientation === "circular";
  if (sequenceData.circular === circular) return sequenceData;
  return { ...sequenceData, circular };
}

export type {
  StaticMapHighlightGroup,
  StaticMapHighlightSpan,
  StaticMapMarker,
  StaticMapSite,
} from "./map-selection-layers";

/**
 * Core half-open highlight spans -> the inclusive ranges the pinned fork's
 * `additionalSelectionLayers` draws.
 *
 * The adapter owns the conversion (and the wrap split); this re-export keeps the
 * preview's public helper for its callers.
 */
export function highlightSelectionRanges(
  spans: readonly StaticMapHighlightSpan[],
  length: number,
): readonly OveInclusiveRange[] {
  return inclusiveRangesForSpans(spans, length);
}

function projectionMessage(error: unknown): string {
  if (error instanceof AdapterDocumentError) {
    const detail = error.diagnostics[0]?.message;
    return detail === undefined ? error.message : `${error.message}: ${detail}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Project one document through the adapter, or name why it cannot be drawn.
 * Exported without React so the DNA-only guard and topology choice are tested
 * headlessly.
 */
export function projectStaticMap(
  document: MoleculeDocument,
  surfaceId = `static-map:${document.documentId}:${String(document.revision)}`,
  preparedProjection: DocumentProjectionSnapshot | null = null,
): StaticMapProjection {
  if (document.molecule !== "dna") {
    return {
      ok: false,
      code: "static-map.non-dna",
      reason: `The static map projects DNA only; "${document.name}" is a ${document.molecule} document.`,
    };
  }
  try {
    const projected = projectDocument(document, { surfaceId }, preparedProjection);
    return { ok: true, sequenceData: projected.sequenceData };
  } catch (error) {
    return {
      ok: false,
      code: "static-map.projection-failed",
      reason: projectionMessage(error),
    };
  }
}

export interface StaticMapPreviewProps {
  /** The document to draw. Only a DNA document projects. */
  readonly document: MoleculeDocument;
  /**
   * The document's shared parsed/binding snapshot, when the host session has
   * one. Ignored unless its source is this exact document object.
   */
  readonly preparedProjection?: DocumentProjectionSnapshot | null;
  /** Visible caption above the canvas, e.g. `backbone · 44 bp`. */
  readonly label: string;
  /** Prefix for the wrapper, canvas and refusal test ids. */
  readonly testId: string;
  /** Canvas height in pixels; defaults by topology. */
  readonly height?: number;
  /** Extra class for layout in the host surface. */
  readonly className?: string;
  /** Optional OVE search layers (History Colors is deferred; no caller yet). */
  readonly searchLayers?: readonly unknown[];
  /** Optional OVE selection layers drawn over the static map. */
  readonly additionalSelectionLayers?: readonly unknown[];
  /** Highlight spans drawn in the selection channel; no command is issued. */
  readonly highlightSpans?: readonly StaticMapHighlightSpan[];
  /** Additional styled highlight passes, each with its own design token. */
  readonly highlightGroups?: readonly StaticMapHighlightGroup[];
  /** Point marks drawn as selection-layer carets; no command is issued. */
  readonly markers?: readonly StaticMapMarker[];
  /**
   * A pointer gesture on an already-drawn marker that publishes a stable
   * identity (`StaticMapMarker.id`). The preview enables pointer hit testing on
   * those marker nodes only and reports the identity from the current render's
   * token lookup; an unmatched, stale or anonymous gesture stays inert. Absent,
   * every marker is a drawing and the canvas stays fully passive.
   */
  readonly onMarkerSelect?: ((id: string) => void) | undefined;
  /** Existing selection scope when distinct results may render an identical snapshot. */
  readonly markerSelectionScope?: string | undefined;
  /**
   * Extra facts rendered as `data-*` on the wrapper and canvas, so a test or a
   * capture reads the numbers the host actually passed instead of parsing the
   * SVG. Keys are kebab-case; a key that is not `[a-z0-9-]+` is dropped.
   */
  readonly measures?: Readonly<Record<string, string | number>>;
  /** Extra content rendered under the caption, e.g. a revision note. */
  readonly captionDetail?: ReactNode;
  /** Draw the map as a circle or a linear row, independent of topology. */
  readonly orientation?: MapOrientation;
  /** The shared Display checks; absent means the preview's own defaults. */
  readonly display?: MapDisplayOptions;
  /**
   * Real restriction-enzyme names the host already resolved from science or
   * payload sites. Absent or empty draws no cut-site layer; this never asks
   * OVE to search or fall back to every enzyme.
   */
  readonly mapEnzymes?: readonly string[] | undefined;
  /**
   * Real site occurrences resolved by the host's science/payload path, with
   * stable keys and exact coordinates. They drive the selected/preparation
   * callouts and the dense accessible legend; repeated names stay distinct.
   */
  readonly sites?: readonly StaticMapSite[] | undefined;
  /** Stable keys of the explicitly selected site occurrences. */
  readonly selectedSiteKeys?: readonly string[] | undefined;
  /** Select one site occurrence from the accessible legend. */
  readonly onSiteSelect?: ((key: string) => void) | undefined;
  /**
   * Hide OVE's own cut-site label group when the site legend discloses every
   * occurrence, avoiding its colliding label relaxer. Defaults on for a dense
   * site set with a legend; the cut ticks and selected callouts stay drawn.
   */
  readonly denseSiteFallback?: boolean | undefined;
  /**
   * Opt a circular preview into the panel profile's full outer annotation
   * labels. Absent or false preserves the default inside labels for every
   * other preview.
   */
  readonly fullOuterAnnotationLabels?: boolean | undefined;
  /** Suppress individual label groups while keeping their drawn shapes. */
  readonly annotationLabelVisibility?: Readonly<Record<string, boolean>> | undefined;
  /**
   * Fill the host's height as well as its width. The dialog's quadrants are
   * sized by the viewport, so a fixed pixel height would leave the map as a
   * thumbnail; the measured box keeps the map filling whatever room it has.
   */
  readonly fill?: boolean;
  /** Remount key increment for an explicit Fit action. */
  readonly fitToken?: number | undefined;
  /** Draw the molecule's own name and length in the circular map centre. */
  readonly showName?: boolean | undefined;
  /**
   * Omit the preview's own header row when the host renders the map identity
   * beside the map instead (the History graph caption does). The accessible
   * name and canvas test ids stay unchanged.
   */
  readonly hideLabel?: boolean | undefined;
  /** Append the molecule's topology beside the length in the header. */
  readonly showTopology?: boolean | undefined;
  /** Chrome height reserved above a filled canvas (default 56). */
  readonly chromeHeight?: number | undefined;
  /**
   * Resolve a linear canvas to its measured content plus the canvas border
   * instead of never shrinking below the caller's height. The History graph
   * sizes its frames from the drawn linear track.
   */
  readonly shrinkLinearToContent?: boolean | undefined;
  /** Report the resolved linear canvas height to the host layout after measurement. */
  readonly onLinearFrameHeight?: ((height: number) => void) | undefined;
  /**
   * Hide later colliding linear ruler labels while keeping spaced labels and
   * every tick mark. Presentation-only; coordinates and annotations stay intact.
   */
  readonly declutterLinearAxis?: boolean | undefined;
}

/** Chrome above the canvas in a filled preview: its label row and controls. */
const FILL_CHROME_HEIGHT = 56;
/** A filled preview never collapses below a readable map. */
const FILL_MIN_HEIGHT = 160;

/**
 * The measured layout width of the preview container. A preview inside a
 * scaled host (the History graph's zoomed canvas) reads its visual rect, so
 * divide out that ancestor scale for both circular and linear orientations.
 */
function useContainerWidth(ref: RefObject<HTMLDivElement>, transformAware: boolean): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return undefined;
    const update = (): void => {
      const rect = element.getBoundingClientRect();
      const next = transformAware
        ? unscaledVisualMeasurement(rect.width, rect.width, element.offsetWidth)
        : rect.width;
      setWidth((current) => (Math.abs(current - next) < 1 ? current : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return (): void => {
      observer.disconnect();
    };
  }, [ref, transformAware]);
  return width;
}

/**
 * Measure the box a filled preview has to fill. The host is the preview's
 * parent (the quadrant cell or the `.assembly-preview` column), and the
 * chrome allowance is the label row plus any controls above the canvas. A
 * preview inside a scaled host converts its visual height back to layout
 * pixels for both circular and linear orientations.
 */
function useFilledHeight(
  ref: RefObject<HTMLDivElement>,
  fill: boolean,
  chromeHeight: number,
  transformAware: boolean,
): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (!fill) return undefined;
    const element = ref.current;
    const host = element?.parentElement ?? null;
    if (host === null) return undefined;
    const measure = (): void => {
      const rect = host.getBoundingClientRect();
      const hostHeight = transformAware
        ? unscaledVisualMeasurement(rect.height, rect.width, host.offsetWidth)
        : rect.height;
      const measured = hostHeight - chromeHeight;
      setHeight((current) => (Math.abs(current - measured) < 1 ? current : measured));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return (): void => {
      observer.disconnect();
    };
  }, [chromeHeight, fill, ref, transformAware]);
  return height;
}

/**
 * The preview wrapper's class list, including the host's extra class and, only
 * for a preview with an opted-in pointer marker, the private interaction
 * modifier that scopes the pointer rules.
 */
function previewClasses(
  className: string | undefined,
  markerInteractive: boolean,
  orientation: MapOrientation,
): string {
  const classes = [
    "static-map-preview",
    orientation === "circular" ? "static-map-preview--circular" : "static-map-preview--linear",
  ];
  if (markerInteractive) classes.push("static-map-preview--markers");
  if (className !== undefined) classes.push(className);
  return classes.join(" ");
}

/** The canvas height: the filled box, the host's height, or the orientation default. */
function resolvedPreviewHeight(
  fill: boolean,
  height: number | undefined,
  availableHeight: number,
  orientation: MapOrientation,
): number {
  if (fill) return Math.max(FILL_MIN_HEIGHT, Math.floor(availableHeight));
  if (height !== undefined) return height;
  return orientation === "circular" ? STATIC_MAP_CIRCULAR_HEIGHT : STATIC_MAP_LINEAR_HEIGHT;
}

interface PreviewFitState {
  readonly key: string;
  readonly circularScale: number;
  readonly linearHeight: number;
  readonly measuredWidth: number;
  readonly measuredHeight: number;
}

const EMPTY_FIT_STATE: PreviewFitState = {
  key: "",
  circularScale: 1,
  linearHeight: 0,
  measuredWidth: 0,
  measuredHeight: 0,
};

function rectFromElement(element: Element, origin: DOMRect, scale: number): MapContentRect | null {
  const box = element.getBoundingClientRect();
  if (!(box.width > 0.01 && box.height > 0.01)) return null;
  const style = window.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return null;
  }
  return layoutRectFromVisual(box, origin, scale);
}

/** Leaf SVG elements that actually paint content inside the circular map. */
const DRAWN_CONTENT_TAGS = new Set([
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

/** Non-rendered helpers and their descendants never constrain the fit. */
const NON_CONTENT_ANCESTORS =
  ".veHiddenAxis, defs, clipPath, mask, symbol, pattern, linearGradient, radialGradient, marker";

function isMeasuredContentNode(node: Element): boolean {
  if (!DRAWN_CONTENT_TAGS.has(node.tagName.toLowerCase())) return false;
  return node.closest(NON_CONTENT_ANCESTORS) === null;
}

/** Visible drawn content boxes of the circular panel, in canvas coordinates. */
function measuredCircularContent(
  canvas: HTMLElement,
  origin: DOMRect,
  scale: number,
): MapContentRect[] {
  const view = canvas.querySelector<HTMLElement>(".veCircularView");
  if (view === null) return [];
  const circularSvg = view.querySelector<HTMLElement>(".circularViewSvg");
  if (circularSvg === null) return [];
  const nodes = [
    ...[...circularSvg.querySelectorAll("*")].filter(isMeasuredContentNode),
    ...view.querySelectorAll<HTMLElement>(
      ".veCircularViewMiddleOfVectorText, .veCircularViewTextWrapper",
    ),
  ];
  return nodes.flatMap((node) => {
    const rect = rectFromElement(node, origin, scale);
    return rect === null ? [] : [rect];
  });
}

/** The circular view's centre in the same canvas-local coordinates as its content boxes. */
function circularContentCenter(
  canvas: HTMLElement,
  origin: DOMRect,
  scale: number,
): { readonly x: number; readonly y: number } {
  const viewRect = canvas.querySelector<HTMLElement>(".veCircularView")?.getBoundingClientRect();
  if (viewRect === undefined) {
    return { x: origin.width / (2 * scale), y: origin.height / (2 * scale) };
  }
  return {
    x: (viewRect.left + viewRect.width / 2 - origin.left) / scale,
    y: (viewRect.top + viewRect.height / 2 - origin.top) / scale,
  };
}

/** Visible drawn content boxes of the linear panel, in layout canvas coordinates. */
function measuredLinearContent(
  canvas: HTMLElement,
  origin: DOMRect,
  scale: number,
): MapContentRect[] {
  const view = canvas.querySelector<HTMLElement>(".veLinearView");
  if (view === null) return [];
  const rects: MapContentRect[] = [];
  for (const node of view.querySelectorAll("*")) {
    if (node.classList.contains("veHiddenAxis")) continue;
    const tag = node.tagName.toLowerCase();
    if (tag === "defs" || tag === "title" || tag === "desc") continue;
    const rect = rectFromElement(node, origin, scale);
    if (rect !== null) rects.push(rect);
  }
  return rects;
}

/** The top safe inset occupied by absolute preview controls over the canvas. */
function measuredTopInset(canvas: HTMLElement, scale: number): number {
  const stage = canvas.closest<HTMLElement>(".assembly-preview__stage");
  if (stage === null) return 0;
  const canvasBox = canvas.getBoundingClientRect();
  let inset = 0;
  for (const control of stage.querySelectorAll<HTMLElement>(
    ".assembly-preview__controls, .assembly-preview__layer-tools",
  )) {
    const box = control.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    if (box.bottom <= canvasBox.top || box.top >= canvasBox.bottom) continue;
    inset = Math.max(inset, (box.bottom - canvasBox.top) / scale + 2);
  }
  return inset;
}

function fitSignature(parts: readonly (string | number | boolean | undefined)[]): string {
  return parts.map((part) => (part === undefined ? "" : String(part))).join("|");
}

function circularRotationBlocksFit(canvas: HTMLElement, shape: "circular" | "linear"): boolean {
  return shape === "circular" && circularRotationChromeVisible(canvas);
}

/**
 * Measure the mounted OVE content and derive a stable fit.
 *
 * Re-measures after resize, DOM/font/layer/selection mutations and theme class
 * changes. The circular scale is applied by CSS around the canvas centre and
 * the linear content height by growing the canvas; neither changes the
 * molecule's true coordinates or the host's selection state.
 */
function usePreviewFit({
  canvasHostRef,
  containerRef,
  enabled,
  shape,
  measureKey,
  containerWidth,
  availableHeight,
  baseHeight,
}: {
  readonly canvasHostRef: RefObject<HTMLDivElement | null>;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly enabled: boolean;
  readonly shape: "circular" | "linear";
  readonly measureKey: string;
  readonly containerWidth: number;
  readonly availableHeight: number;
  readonly baseHeight: number;
}): PreviewFitState {
  const [fit, setFit] = useState<PreviewFitState>({ ...EMPTY_FIT_STATE, key: measureKey });
  const appliedScaleRef = useRef(1);
  const effective: PreviewFitState =
    fit.key === measureKey ? fit : { ...EMPTY_FIT_STATE, key: measureKey };
  appliedScaleRef.current = shape === "circular" ? effective.circularScale : 1;

  useLayoutEffect(() => {
    if (!enabled) return undefined;
    const canvas = canvasHostRef.current;
    if (canvas === null) return undefined;
    let cancelled = false;
    let frame = 0;
    let attempts = 0;

    const apply = (): void => {
      if (cancelled) return;
      const origin = canvas.getBoundingClientRect();
      const width = Math.max(0, canvas.clientWidth);
      const height = Math.max(0, canvas.clientHeight);
      if (!(width > 0 && height > 0)) return;
      if (circularRotationBlocksFit(canvas, shape)) return;
      if (shape === "circular") {
        const scale = visualTransformScale(origin.width, canvas.offsetWidth);
        const rects = measuredCircularContent(canvas, origin, scale);
        const center = circularContentCenter(canvas, origin, scale);
        const extents: CircularContentExtents = circularContentExtents(rects, center.x, center.y);
        const hasContent = extents.left + extents.right + extents.top + extents.bottom > 0;
        if (!hasContent && attempts < 30) {
          attempts += 1;
          frame = window.requestAnimationFrame(() => {
            frame = 0;
            apply();
          });
          return;
        }
        const nextScale = computeCircularFitScale(
          extents,
          {
            width,
            height,
            topInset: measuredTopInset(canvas, scale),
            margin: 4,
          },
          appliedScaleRef.current,
        );
        const measuredWidth = Math.round((extents.left + extents.right) * 100) / 100;
        const measuredHeight = Math.round((extents.top + extents.bottom) * 100) / 100;
        setFit((current) =>
          current.key === measureKey &&
          Math.abs(current.circularScale - nextScale) < 0.005 &&
          Math.abs(current.measuredWidth - measuredWidth) < 0.5 &&
          Math.abs(current.measuredHeight - measuredHeight) < 0.5
            ? current
            : {
                key: measureKey,
                circularScale: nextScale,
                linearHeight: current.linearHeight,
                measuredWidth,
                measuredHeight,
              },
        );
        return;
      }
      const scale = visualTransformScale(origin.width, canvas.offsetWidth);
      const rects = measuredLinearContent(canvas, origin, scale);
      const span = verticalContentSpan(rects);
      if (!(span > 0) && attempts < 30) {
        attempts += 1;
        frame = window.requestAnimationFrame(() => {
          frame = 0;
          apply();
        });
        return;
      }
      const nextHeight = Math.round(Math.max(span, verticalContentBottom(rects)) * 100) / 100;
      setFit((current) =>
        current.key === measureKey &&
        Math.abs(current.linearHeight - nextHeight) < 0.5 &&
        Math.abs(current.measuredHeight - nextHeight) < 0.5
          ? current
          : {
              key: measureKey,
              circularScale: current.circularScale,
              linearHeight: nextHeight,
              measuredWidth: Math.round(width * 100) / 100,
              measuredHeight: nextHeight,
            },
      );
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
      isRotationChromeVisible: () => circularRotationChromeVisible(canvas),
      onDeferredFit: schedule,
    });
    const scheduleLayoutChange = (): void => {
      if (mutationsGuard.shouldDeferLayoutFit()) {
        mutationsGuard.deferPendingFit();
        return;
      }
      schedule();
    };
    const mutations = new MutationObserver((records) => {
      if (mutationsGuard.observeMutations(records, canvas)) schedule();
    });
    const resizes = new ResizeObserver(scheduleLayoutChange);
    const themeObserver = new MutationObserver(scheduleLayoutChange);
    window.addEventListener("resize", scheduleLayoutChange);
    apply();
    mutations.observe(canvas, {
      attributes: true,
      attributeFilter: ["class", "d", "points", "style", "transform"],
      childList: true,
      subtree: true,
    });
    resizes.observe(canvas);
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
  }, [
    availableHeight,
    baseHeight,
    canvasHostRef,
    containerRef,
    containerWidth,
    enabled,
    measureKey,
    shape,
  ]);

  return effective;
}

/** The mount key base, keeping the default key byte-identical when not opted in. */
function previewMountKeyBase(
  testId: string,
  document: MoleculeDocument,
  orientation: MapOrientation | undefined,
  fullOuterAnnotationLabels: boolean | undefined,
  fitToken: number,
): string {
  const outerLabelSuffix = fullOuterAnnotationLabels === true ? ":outer-labels" : "";
  const fitSuffix = fitToken === 0 ? "" : `:fit-${String(fitToken)}`;
  return `${testId}:${document.documentId}:${String(document.revision)}:${orientation ?? "auto"}${outerLabelSuffix}${fitSuffix}`;
}

/** The `data-*` facts the wrapper and canvas both publish. */
function previewDataAttributes(
  highlight: {
    readonly highlightSpans?: readonly StaticMapHighlightSpan[] | undefined;
    readonly highlightGroups?: readonly unknown[] | undefined;
    readonly markers?: readonly StaticMapMarker[] | undefined;
  },
  highlightRanges: number,
  measureData: Readonly<Record<string, string | number>>,
): Record<string, string | number> {
  return {
    "data-highlight-count": highlight.highlightSpans?.length ?? 0,
    "data-highlight-ranges": highlightRanges,
    "data-highlight-spans": (highlight.highlightSpans ?? [])
      .map((span) => `${String(span.start)}-${String(span.end)}`)
      .join(","),
    "data-group-count": highlight.highlightGroups?.length ?? 0,
    "data-marker-count": highlight.markers?.length ?? 0,
    ...measureData,
  };
}

/**
 * The preview's mounted identity and the oriented snapshot that mount draws.
 *
 * Reason: the marker token must be scoped to the preview that is actually
 * mounted, not only to the preview's local marker ids, because a new candidate
 * may reuse those ids. The existing mount identity covers the snapshot; the
 * host selection scope covers result changes with identical snapshots.
 */
function usePreviewMountTarget(
  projection: StaticMapProjection,
  orientation: MapOrientation | undefined,
  baseKey: string,
  containerWidth: number,
): { readonly orientedSnapshot: OveSequenceData | null; readonly mountKey: string | null } {
  const orientedSnapshot = useMemo(
    () =>
      projection.ok === true ? applyPreviewOrientation(projection.sequenceData, orientation) : null,
    [projection, orientation],
  );
  const mountKey = useMemo(
    () =>
      orientedSnapshot !== null && containerWidth > 0
        ? readOnlyMountIdentity(baseKey, orientedSnapshot)
        : null,
    [orientedSnapshot, containerWidth, baseKey],
  );
  return { orientedSnapshot, mountKey };
}

/**
 * The preview's read-only surface mount.
 *
 * Reason: the display orientation is applied to the snapshot's `circular` flag
 * rather than passed as the surface's `orientation` option, so the panel and the
 * drawn molecule always agree and the display copy is never rewritten underneath
 * a linear document. The snapshot content is part of the mount identity because
 * product, PCR and feature previews reuse one synthetic document id and
 * revision 0 while their residues and annotations change. The measured size, the
 * Display record and the selection-channel layers are the presentation fields a
 * later render changes, and they travel in the update delta instead.
 */
function useStaticMapSurfaceMount({
  canvasHostRef,
  orientedSnapshot,
  mountKey,
  surfaceWidth,
  surfaceHeight,
  testId,
  document,
  display,
  mapEnzymes,
  annotationVisibility,
  annotationLabelVisibility,
  selectionLayers,
  searchLayers,
  fullOuterAnnotationLabels,
  showName,
}: {
  readonly canvasHostRef: RefObject<HTMLDivElement | null>;
  readonly orientedSnapshot: OveSequenceData | null;
  readonly mountKey: string | null;
  readonly surfaceWidth: number;
  readonly surfaceHeight: number;
  readonly testId: string;
  readonly document: MoleculeDocument;
  readonly display: MapDisplayOptions;
  readonly mapEnzymes: readonly string[] | undefined;
  readonly annotationVisibility: Readonly<Record<string, boolean>>;
  readonly annotationLabelVisibility: Readonly<Record<string, boolean>>;
  readonly selectionLayers: readonly unknown[] | undefined;
  readonly searchLayers: readonly unknown[] | undefined;
  readonly fullOuterAnnotationLabels: boolean;
  readonly showName: boolean | undefined;
}): void {
  const searchLayerProps = searchLayers === undefined ? {} : { searchLayers };
  const layers = selectionLayers ?? [];
  const enzymes = mapEnzymes ?? EMPTY_ENZYME_SELECTION;
  const mountOptions: ReadOnlySurfaceOptions | null =
    mountKey !== null && orientedSnapshot !== null
      ? {
          surfaceId: `static-map:${testId}:${document.documentId}:${String(document.revision)}`,
          presentation: "map",
          sequenceData: orientedSnapshot,
          width: surfaceWidth,
          height: surfaceHeight,
          display,
          mapEnzymes: enzymes,
          passive: true,
          ...(showName === true ? { showName: true } : {}),
          annotationVisibility,
          annotationLabelVisibility,
          selectionLayers: layers,
          ...(fullOuterAnnotationLabels ? { fullOuterAnnotationLabels: true } : {}),
          ...searchLayerProps,
        }
      : null;
  const mountDelta: ReadOnlySurfaceUpdate | null =
    mountOptions === null
      ? null
      : {
          width: surfaceWidth,
          height: surfaceHeight,
          display,
          mapEnzymes: enzymes,
          annotationVisibility,
          annotationLabelVisibility,
          selectionLayers: layers,
          ...searchLayerProps,
        };
  useReadOnlySurfaceMount(canvasHostRef, mountKey, mountOptions, mountDelta);
}

/**
 * Keep the readable linear ruler labels when a compact frame cannot space all
 * ticks. Labels are restored before each measurement so width changes can
 * bring hidden values back without remounting the OVE surface.
 */
function applyLinearAxisDeclutter(canvas: HTMLElement): void {
  const labels = [...canvas.querySelectorAll<SVGElement>(".veLinearView .veRowViewAxis text")];
  for (const label of labels) {
    if (label.getAttribute("data-og-axis-overlap-hidden") !== "true") continue;
    label.removeAttribute("data-og-axis-overlap-hidden");
    label.removeAttribute("aria-hidden");
    label.style.visibility = "";
  }
  const scale = visualTransformScale(canvas.getBoundingClientRect().width, canvas.offsetWidth);
  const rects = labels.map((label) => {
    const rect = label.getBoundingClientRect();
    return {
      left: rect.left / scale,
      top: rect.top / scale,
      width: rect.width / scale,
      height: rect.height / scale,
    };
  });
  const visible = visibleAxisLabelIndices(rects, 2);
  labels.forEach((label, index) => {
    if (visible.has(index)) return;
    label.setAttribute("data-og-axis-overlap-hidden", "true");
    label.setAttribute("aria-hidden", "true");
    label.style.visibility = "hidden";
  });
}

// eslint-disable-next-line complexity, sonarjs/cognitive-complexity -- one preview composes measured sizing, orientation, marker activation, refusals, site legend and the identity header
export function StaticMapPreview({
  document,
  preparedProjection = null,
  label,
  testId,
  height,
  className,
  searchLayers,
  additionalSelectionLayers,
  highlightSpans,
  highlightGroups,
  markers,
  onMarkerSelect,
  markerSelectionScope,
  measures,
  captionDetail,
  orientation,
  display = DEFAULT_MAP_DISPLAY,
  mapEnzymes,
  sites,
  selectedSiteKeys,
  onSiteSelect,
  denseSiteFallback,
  fullOuterAnnotationLabels,
  annotationLabelVisibility: requestedAnnotationLabelVisibility,
  fill = false,
  fitToken = 0,
  showName,
  hideLabel = false,
  showTopology = false,
  chromeHeight = FILL_CHROME_HEIGHT,
  shrinkLinearToContent = false,
  onLinearFrameHeight,
  declutterLinearAxis = false,
}: StaticMapPreviewProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const resolvedOrientation = orientation ?? document.topology;
  const containerWidth = useContainerWidth(containerRef, true);
  const availableHeight = useFilledHeight(containerRef, fill, chromeHeight, true);

  const projection = useMemo(
    () =>
      projectStaticMap(
        document,
        `static-map:${document.documentId}:${String(document.revision)}`,
        preparedProjection,
      ),
    [document, preparedProjection],
  );
  const availableWidth = Math.max(0, Math.floor(containerWidth) - PREVIEW_CANVAS_BORDER);
  const baseHeight = resolvedPreviewHeight(fill, height, availableHeight, resolvedOrientation);
  const panel = resolvedOrientation === "circular" ? ("circular" as const) : ("rail" as const);
  const denseSites = isDenseSiteSet(sites ?? []);
  const hideSiteLabels = denseSites && denseSiteFallback !== false && (sites?.length ?? 0) > 0;
  // The mount identity is also part of the marker token scope.
  const baseKey = previewMountKeyBase(
    testId,
    document,
    orientation,
    fullOuterAnnotationLabels,
    fitToken,
  );
  const { orientedSnapshot, mountKey } = usePreviewMountTarget(
    projection,
    orientation,
    baseKey,
    containerWidth,
  );
  const skipLinearFit = className?.includes("sequence-minimap__preview") === true;
  const measureKey = fitSignature([
    baseKey,
    orientation ?? "auto",
    resolvedOrientation,
    display.showEnzymes,
    display.showFeatures,
    display.showPrimers,
    display.showTranslationsAndOrfs,
    display.showColors,
    display.showLocations,
    (mapEnzymes ?? []).join(","),
    (sites ?? [])
      .map(
        (site) =>
          `${site.key}:${String(site.position)}:${site.priority ?? ""}:${site.selected ? "1" : "0"}`,
      )
      .join(","),
    (selectedSiteKeys ?? []).join(","),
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
    (highlightSpans ?? []).map((span) => `${String(span.start)}-${String(span.end)}`).join(","),
    fill ? "fill" : "fixed",
    chromeHeight,
  ]);
  const fit = usePreviewFit({
    canvasHostRef,
    containerRef,
    enabled: previewFitEnabled(
      projection.ok,
      containerWidth,
      resolvedOrientation,
      skipLinearFit,
      onLinearFrameHeight !== undefined,
    ),
    shape: resolvedOrientation === "circular" ? "circular" : "linear",
    measureKey,
    containerWidth,
    availableHeight,
    baseHeight,
  });
  const measuredLinearHeight =
    !skipLinearFit && resolvedOrientation === "linear" && fit.linearHeight > 0
      ? fittedLinearHeight(
          shrinkLinearToContent ? 0 : fill ? FILL_MIN_HEIGHT : baseHeight,
          fit.linearHeight,
          {
            minimum: fill ? FILL_MIN_HEIGHT : 0,
            padding: PREVIEW_CANVAS_BORDER,
          },
        )
      : 0;
  const resolvedHeight = measuredLinearHeight > 0 ? measuredLinearHeight : baseHeight;
  const surface = previewSurfaceDimensions(
    resolvedOrientation === "circular" ? "circular" : "linear",
    availableWidth,
    // The canvas border is 1 px each side; the mounted OVE surface fills the
    // bordered box, so its height must be the inner height, not the outer one.
    Math.max(0, resolvedHeight - PREVIEW_CANVAS_BORDER),
  );
  // Reason: OVE's preview store is recreated when this record changes identity,
  // so a fresh object every render would rebuild the whole editor on every
  // parent render.
  const annotationVisibility = useMemo(
    () => previewAnnotationVisibility(display, { panel, mapEnzymes }),
    [display, mapEnzymes, panel],
  );
  const annotationLabelVisibility = useMemo(() => {
    const labels = previewAnnotationLabelVisibility(display, requestedAnnotationLabelVisibility, {
      panel,
      mapEnzymes,
    });
    return hideSiteLabels ? { ...labels, cutsites: false } : labels;
  }, [display, hideSiteLabels, mapEnzymes, panel, requestedAnnotationLabelVisibility]);
  const highlightLayers = useMemo(
    () => highlightSelectionRanges(highlightSpans ?? [], document.residues.length),
    [highlightSpans, document.residues.length],
  );
  const highlightLayerList = useMemo(
    () => selectionLayersForHighlightGroups(highlightGroups, document.residues.length),
    [highlightGroups, document.residues.length],
  );
  // Reason: only a marker the host explicitly labels, on a preview that can
  // report the gesture, carries the adapter's opaque token, and the token is
  // scoped to the mounted preview. Every other marker, highlight and caller
  // layer is handed to the fork exactly as before. One assignment feeds both
  // the drawn layers and the token lookup, so the two can never disagree about
  // an index.
  const markerLayers = useMemo(() => {
    const scope = mountKey === null ? "" : `${mountKey}\u0000${markerSelectionScope ?? ""}`;
    return selectionLayersForMarkers(markers, document.residues.length, {
      onMarkerSelect,
      scope,
    });
  }, [markers, onMarkerSelect, markerSelectionScope, mountKey, document.residues.length]);
  const siteMarkers = useMemo(
    () => cutSiteMarkers(sites, selectedSiteKeys, document.residues.length),
    [document.residues.length, selectedSiteKeys, sites],
  );
  const siteMarkerLayers = useMemo(
    () =>
      selectionLayersForMarkers(siteMarkers, document.residues.length, {
        onMarkerSelect: undefined,
        scope: "",
      }).layers,
    [document.residues.length, siteMarkers],
  );
  const styledLayers = useMemo(
    () => [...highlightLayerList, ...markerLayers.layers, ...siteMarkerLayers],
    [highlightLayerList, markerLayers, siteMarkerLayers],
  );
  // Reason: a preview is interactive only when the host supplied the open
  // action this render and at least one identified marker actually resolved a
  // token. Every other preview keeps the shipped passive behavior: no capture
  // listener and no pointer opt-in class.
  const markerInteractive = markerInteractionEnabled(onMarkerSelect, markerLayers.lookup);
  const classes = previewClasses(className, markerInteractive, resolvedOrientation);
  // Reason: the fork's extra layers carry no click callback for an ordinary
  // layer and both caret renderers stop a bubbling click, so the one gesture
  // the preview can receive is a capture-phase click at its own boundary. The
  // lookup and the callback are read through refs, so a re-render that mints
  // new tokens (or drops a stale one) is honoured without rebinding the
  // listener; the binding itself follows the interactive opt-in.
  const markerLookupRef = useRef<ReadonlyMap<string, string>>(markerLayers.lookup);
  const onMarkerSelectRef = useRef(onMarkerSelect);
  useLayoutEffect(() => {
    markerLookupRef.current = markerLayers.lookup;
    onMarkerSelectRef.current = onMarkerSelect;
  }, [markerLayers, onMarkerSelect]);
  useEffect(() => {
    const boundary = containerRef.current;
    if (!markerInteractive || boundary === null) return undefined;
    return attachMarkerActivation(
      boundary,
      () => markerLookupRef.current,
      (id) => {
        onMarkerSelectRef.current?.(id);
      },
    );
  }, [markerInteractive]);
  const onLinearFrameHeightRef = useRef(onLinearFrameHeight);
  useLayoutEffect(() => {
    onLinearFrameHeightRef.current = onLinearFrameHeight;
  }, [onLinearFrameHeight]);
  useEffect(() => {
    if (
      onLinearFrameHeightRef.current === undefined ||
      resolvedOrientation !== "linear" ||
      fit.linearHeight <= 0
    ) {
      return;
    }
    onLinearFrameHeightRef.current(resolvedHeight);
  }, [fit.linearHeight, resolvedHeight, resolvedOrientation]);
  useLayoutEffect(() => {
    if (!declutterLinearAxis || resolvedOrientation !== "linear") return undefined;
    const canvas = canvasHostRef.current;
    if (canvas === null) return undefined;
    let disposed = false;
    let frame = 0;
    const run = (): void => {
      if (disposed || frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        if (!disposed) applyLinearAxisDeclutter(canvas);
      });
    };
    run();
    const observer = new MutationObserver((records) => {
      if (
        records.length > 0 &&
        records.every(
          (record) =>
            record.type === "attributes" &&
            record.target instanceof Element &&
            record.target.matches(".veRowViewAxis text"),
        )
      ) {
        return;
      }
      run();
    });
    observer.observe(canvas, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "transform", "d", "points"],
    });
    const resize = new ResizeObserver(run);
    resize.observe(canvas);
    return (): void => {
      disposed = true;
      if (frame !== 0) window.cancelAnimationFrame(frame);
      observer.disconnect();
      resize.disconnect();
    };
  }, [containerWidth, declutterLinearAxis, measureKey, resolvedOrientation]);
  const selectionLayers = useMemo(() => {
    const layers = [...highlightLayers, ...styledLayers];
    if (layers.length === 0) return additionalSelectionLayers;
    if (additionalSelectionLayers === undefined) return layers;
    return [...additionalSelectionLayers, ...layers];
  }, [additionalSelectionLayers, highlightLayers, styledLayers]);
  const measureData = useMemo(() => {
    const entries = Object.entries(measures ?? {}).flatMap(([key, value]) =>
      /^[a-z0-9-]+$/u.test(key) ? [[`data-${key}`, value] as const] : [],
    );
    return Object.fromEntries(entries);
  }, [measures]);
  const highlightData = previewDataAttributes(
    { highlightSpans, highlightGroups, markers },
    highlightLayers.length,
    measureData,
  );
  const siteData = {
    "data-site-count": sites?.length ?? 0,
    "data-site-dense": denseSites ? "true" : "false",
    "data-site-labels": hideSiteLabels ? "disclosed" : "ove",
    "data-site-marker-count": siteMarkers.length,
    "data-selected-sites": (selectedSiteKeys ?? []).join(","),
  };
  const labelPresentation = staticMapLabelPresentation(
    label,
    document.residues.length,
    resolvedOrientation,
  );
  const canvasStyle: CSSProperties =
    resolvedOrientation === "circular"
      ? ({
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          height: `${String(resolvedHeight)}px`,
          "--map-fit-scale": String(fit.circularScale),
        } as CSSProperties)
      : { height: `${String(resolvedHeight)}px` };

  useStaticMapSurfaceMount({
    canvasHostRef,
    orientedSnapshot,
    mountKey,
    surfaceWidth: surface.width,
    surfaceHeight: surface.height,
    testId,
    document,
    display,
    mapEnzymes,
    annotationVisibility,
    annotationLabelVisibility,
    selectionLayers,
    searchLayers,
    fullOuterAnnotationLabels: fullOuterAnnotationLabels === true,
    showName,
  });

  if (!projection.ok) {
    return (
      <div
        ref={containerRef}
        className={classes}
        data-testid={testId}
        {...highlightData}
        {...siteData}
      >
        {hideLabel ? null : <span className="static-map-preview__label">{label}</span>}
        <p
          className="static-map-preview__refusal"
          data-testid={`${testId}-empty`}
          data-refusal-code={projection.code}
        >
          {`The map cannot be drawn: ${projection.reason}`}
        </p>
      </div>
    );
  }

  if (containerWidth <= 0) {
    return (
      <div
        ref={containerRef}
        className={classes}
        data-testid={testId}
        aria-busy="true"
        {...highlightData}
        {...siteData}
      />
    );
  }

  return (
    <div
      ref={containerRef}
      className={classes}
      data-testid={testId}
      data-preview-show-name={showName === true ? "true" : "false"}
      {...highlightData}
      {...siteData}
    >
      {hideLabel ? null : (
        <span className="static-map-preview__label">
          <span className="static-map-preview__name" title={label}>
            {label}
          </span>
          {labelPresentation.showLength ? (
            <span className="static-map-preview__length">
              {`${document.residues.length.toLocaleString("en-US")} bp${
                showTopology ? ` · ${document.topology}` : ""
              }`}
            </span>
          ) : null}
        </span>
      )}
      {captionDetail}
      {/* Reason: every mount key gets its own host element. A container that
          already hosted a torn-down surface can swallow the next root's first
          commit, so the surface never draws; a fresh element cannot. */}
      <div className="static-map-preview__map-shell">
        <div
          key={mountKey ?? "unmounted"}
          ref={canvasHostRef}
          className={
            resolvedOrientation === "circular"
              ? "static-map-preview__canvas static-map-preview__canvas--circular"
              : "static-map-preview__canvas static-map-preview__canvas--linear"
          }
          style={canvasStyle}
          role="img"
          aria-label={labelPresentation.accessibleLabel}
          data-testid={`${testId}-canvas`}
          data-preview-width={availableWidth}
          data-preview-topology={document.topology}
          data-preview-orientation={resolvedOrientation}
          data-preview-length={document.residues.length}
          data-preview-fill={fill ? "true" : "false"}
          data-preview-height={resolvedHeight}
          data-preview-base-height={baseHeight}
          data-preview-fit-scale={fit.circularScale}
          data-preview-measured-width={fit.measuredWidth}
          data-preview-measured-height={fit.measuredHeight}
          data-preview-linear-content-height={fit.linearHeight}
          data-preview-surface-width={surface.width}
          data-preview-surface-height={surface.height}
          data-preview-fit={fitToken}
          {...highlightData}
          {...siteData}
        />
        <MapMarkerCallouts
          markers={markers}
          siteMarkers={siteMarkers}
          length={document.residues.length}
          shape={resolvedOrientation === "circular" ? "circular" : "linear"}
          measureToken={`${mountKey ?? `fit:${String(fitToken)}:${resolvedOrientation}`}:scale-${String(fit.circularScale)}:h-${String(fit.linearHeight)}`}
        />
      </div>
      <MapSiteLegend
        sites={sites ?? []}
        selectedSiteKeys={selectedSiteKeys}
        onSiteSelect={onSiteSelect}
        testId={testId}
      />
    </div>
  );
}
