/**
 * Adapter-owned read-only OVE map/row boundary (CU01).
 *
 * Renders an already-projected `OveSequenceData` snapshot in one isolated OVE
 * store per mount, with no command sink and no editable handle. The shell owns
 * selection, highlights and display state and hands them in as controlled
 * presentation; the surface reports gestures back through callbacks and never
 * writes a document, a revision or a History entry.
 *
 * Invariants kept here:
 * - One `makeStore()` per mount; the input snapshot is never mutated.
 * - Map/row display mode is independent of biological topology; gesture
 *   normalization still uses the snapshot's topology, so a wrapped selection is
 *   refused by name on a linear molecule.
 * - Selection and highlights are presentation only, drawn through the fork's
 *   own channels; the selection is drawn first and a highlight never displaces it.
 * - Invalid values are refused by their conversion code, never guessed. The
 *   fork's exact `(-1, -1)` is its synthetic clear (paired with a caret), so it
 *   is not reported as a gesture and never wipes a just-reported caret/range.
 * - Annotation clicks are consumed and report only their canonical span or
 *   stable id, so they cannot clobber a selection.
 *
 * The pure gesture decisions live in `read-only-gestures.ts` so the node unit
 * suite can pin them without loading the fork.
 */
import { createRoot, type Root } from "react-dom/client";
import { Provider } from "react-redux";
import type { AnyAction, Store } from "redux";
import makeStore from "@teselagen/ove/createVectorEditor/makeStore.js";
import { RowView } from "@teselagen/ove/RowView/index.js";
import SimpleCircularOrLinearView from "@teselagen/ove/SimpleCircularOrLinearView.js";
import { ReadOnlyCircularView } from "./read-only-circular-view.js";
import updateEditor from "@teselagen/ove/updateEditor.js";
import { actions as oveActions } from "@teselagen/ove/redux/index.js";
import selectors from "@teselagen/ove/selectors/index.js";
import { editorClicked as guardedEditorClicked } from "@teselagen/ove/withEditorInteractions/clickAndDragUtils.js";
import {
  OveConversionError,
  projectSelection,
  type AdapterSelection,
  type OveSelectionLayer,
} from "./coordinates.js";
import {
  mergeSelectionLayers,
  sanitizeHighlightLayers,
  type OveHighlightLayer,
} from "./highlight-layers.js";
import type { OveSequenceData } from "./projection.js";
import { applyCircularAxisLabelDeclutter } from "./axis-label-declutter.js";
import {
  annotationGestureFromOve,
  caretGestureFromOve,
  extendSingleRangeForShift,
  isSyntheticClearLayer,
  readOnlyEditorName,
  selectionGestureFromOve,
  type OveAnnotationGestureInput,
  type ReadOnlyAnnotationGesture,
} from "./read-only-gestures.js";
import {
  DEFAULT_MAP_DISPLAY,
  DEFAULT_VIEW_OPTIONS,
  enzymeFilterOptions,
  mapPanelForTopology,
  readOnlyPanelPresentation,
  sameEnzymeSelection,
  type MapDisplayOptions,
  type MapOrientation,
  type OvePanel,
  type ReadOnlyPanelPresentation,
  type ViewOptions,
} from "./view-config.js";

/** How the surface draws the snapshot. Fixed at mount; a change is a remount. */
type ReadOnlyPresentation = "map" | "rows";

/** A gesture or update the surface refused, with the refusal's own code. */
interface ReadOnlyGestureRefusal {
  readonly code: string;
  readonly message: string;
}

export interface ReadOnlySurfaceOptions {
  /** Identity of this mount; the editor name is derived from it. */
  readonly surfaceId: string;
  readonly presentation: ReadOnlyPresentation;
  /** An already-projected snapshot. The mount renders a display copy of it. */
  readonly sequenceData: OveSequenceData;
  /** Measured size in pixels. A zero dimension renders nothing. */
  readonly width: number;
  readonly height: number;
  /**
   * Map display shape: the circular panel or the pinned fork's rail panel.
   * Absent means the snapshot's topology decides. Ignored by `rows`. It never
   * edits the document's topology.
   */
  readonly orientation?: MapOrientation;
  /** Controlled selection. `null` or absent draws no selection. */
  readonly selection?: AdapterSelection | null;
  /**
   * Persistent highlight layers. They merge with, never replace, the selection,
   * and layers outside the molecule are dropped.
   */
  readonly highlightLayers?: readonly OveHighlightLayer[];
  /** The Display menu's check state; absent means `DEFAULT_MAP_DISPLAY`. */
  readonly display?: MapDisplayOptions;
  /** The persisted view toggles; absent means `DEFAULT_VIEW_OPTIONS`. */
  readonly viewOptions?: ViewOptions;
  /**
   * Restriction enzymes the map may draw, through OVE's own enzyme-filter
   * path. Absent draws no enzyme sites and leaves the profile untouched; an
   * explicit empty selection draws none instead of falling back to every
   * enzyme. View configuration only: nothing here searches or edits a document.
   */
  readonly mapEnzymes?: readonly string[];
  /** Row strip character width; absent means the fork's own default. */
  readonly rowCharWidth?: number;
  /** Row strip side margin; absent means the fork's own default. */
  readonly rowMarginWidth?: number;
  /**
   * A fully static mount: the fork's `noInteractions` and `hideName`, no gesture
   * handlers and no host focus marker, for StaticMapPreview-style maps and
   * non-interactive row consumers. The controlled selection and highlights still
   * draw as presentation.
   */
  readonly passive?: boolean;
  /**
   * Show the molecule's own name/length in the circular map centre for a
   * passive mount. Absent keeps the passive preview's historical hidden name
   * (the host supplies its own label). Only the circular view reads it.
   */
  readonly showName?: boolean;
  /**
   * Opt a circular map into the panel profile's full outer annotation labels
   * instead of the fork's clamped inside text. Absent or false keeps the
   * surface's existing label rendering for every other consumer. Fixed at
   * mount; ignored for rows and linear maps.
   */
  readonly fullOuterAnnotationLabels?: boolean;
  /**
   * A partial `annotationVisibility` override merged over the panel profile.
   * Consumers that draw their own layer record (the static preview's Display
   * mapping, the wizard's layer dropdown, a primer window's fixed record) pass
   * it through untouched; keys the caller omits keep the panel profile's value.
   * This is a presentation input, never a document write.
   */
  readonly annotationVisibility?: Readonly<Record<string, boolean>>;
  /** A partial `annotationLabelVisibility` override, merged the same way. */
  readonly annotationLabelVisibility?: Readonly<Record<string, boolean>>;
  /**
   * Extra selection-channel layers appended after the projected selection and
   * the highlight layers, passed to the fork verbatim. The caller owns their
   * bounds and styling (History Colors and the static preview's marker carets
   * ride here); this surface neither sanitizes nor reorders them.
   */
  readonly selectionLayers?: readonly unknown[];
  /**
   * OVE search-layer configuration, passed to the view verbatim when present.
   * Absent means no `searchLayers` prop, exactly as the consumers had before.
   */
  readonly searchLayers?: readonly unknown[];
  /**
   * A selection gesture the user made on this surface, normalized to the
   * adapter's typed value. The surface keeps the controlled value until the
   * caller sends the next `update`.
   */
  readonly onSelectionChange?: (selection: AdapterSelection | null) => void;
  /** An annotation click, reported by its canonical span or stable id. */
  readonly onAnnotationClick?: (gesture: ReadOnlyAnnotationGesture) => void;
  /** An invalid selection or gesture, refused by its conversion code. */
  readonly onGestureRefusal?: (refusal: ReadOnlyGestureRefusal) => void;
}

/**
 * A partial presentation update. Every field is optional; `selection: null`
 * clears the selection, and a field left out keeps its current value. The
 * presentation itself is not updatable: changing map/rows is a remount.
 */
export interface ReadOnlySurfaceUpdate {
  readonly selection?: AdapterSelection | null;
  readonly highlightLayers?: readonly OveHighlightLayer[];
  readonly display?: MapDisplayOptions;
  readonly viewOptions?: ViewOptions;
  /** A new enzyme selection; left out keeps the current one. */
  readonly mapEnzymes?: readonly string[];
  readonly width?: number;
  readonly height?: number;
  /** A new partial visibility override; a field left out keeps the current one. */
  readonly annotationVisibility?: Readonly<Record<string, boolean>>;
  readonly annotationLabelVisibility?: Readonly<Record<string, boolean>>;
  /** A new verbatim selection-channel array; left out keeps the current one. */
  readonly selectionLayers?: readonly unknown[];
  /** A new search-layer array; left out keeps the current one. */
  readonly searchLayers?: readonly unknown[];
}

export interface ReadOnlySurfaceHandle {
  readonly surfaceId: string;
  readonly editorName: string;
  readonly presentation: ReadOnlyPresentation;
  /**
   * Apply a presentation delta. An invalid selection is refused through
   * `onGestureRefusal` and leaves the rendered selection untouched.
   */
  update(delta: ReadOnlySurfaceUpdate): void;
  /** Give this surface keyboard focus; false when nothing is focusable. */
  focus(): boolean;
  /**
   * Tear the mount down, restoring the host's previous tabindex and markers.
   * Idempotent. After it, `update` and `focus` throw
   * `ReadOnlySurfaceDisposedError`.
   */
  unmount(): void;
}

/** Thrown by `update`/`focus` after the handle was unmounted. */
class ReadOnlySurfaceDisposedError extends Error {
  readonly surfaceId: string;
  readonly operation: string;

  constructor(surfaceId: string, operation: string) {
    super(`Read-only surface ${surfaceId} was unmounted before ${operation}`);
    this.name = "ReadOnlySurfaceDisposedError";
    this.surfaceId = surfaceId;
    this.operation = operation;
  }
}

function assertMountInput(options: ReadOnlySurfaceOptions): void {
  if (!options.surfaceId.trim()) {
    throw new Error("A read-only mount requires a non-empty surfaceId");
  }
  if (options.presentation !== "map" && options.presentation !== "rows") {
    throw new Error(`Unknown read-only presentation ${String(options.presentation)}`);
  }
  const sequenceData = options.sequenceData;
  if (
    sequenceData === null ||
    typeof sequenceData !== "object" ||
    typeof sequenceData.sequence !== "string"
  ) {
    throw new Error("A read-only mount requires a projected OveSequenceData snapshot");
  }
  if (!isNonNegativeFinite(options.width) || !isNonNegativeFinite(options.height)) {
    throw new Error("A read-only mount requires finite, non-negative width and height");
  }
}

/** Restore one host dataset key to the value it held before the mount. */
function restoreDataset(dataset: DOMStringMap, key: string, previous: string | undefined): void {
  if (previous === undefined) delete dataset[key];
  else dataset[key] = previous;
}

/** A measured dimension is finite and not negative. */
function isNonNegativeFinite(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

/** Resolve an update's width/height, keeping the current value when invalid. */
function resolvedDimension(value: number | undefined, current: number): number {
  if (value === undefined || !isNonNegativeFinite(value)) return current;
  return Math.floor(value);
}

/**
 * The controlled selection and highlight layers as OVE props. The primary pair
 * is present only when it names a residue; extra layers only when any exist.
 */
function presentationLayerProps(
  projected: {
    readonly selectionLayer: OveSelectionLayer;
    readonly additionalSelectionLayers: readonly OveSelectionLayer[];
  },
  additionalLayers: readonly unknown[],
): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  if (projected.selectionLayer.start >= 0 && projected.selectionLayer.end >= 0) {
    props.selectionLayer = projected.selectionLayer;
  }
  if (additionalLayers.length > 0) {
    props.additionalSelectionLayers = additionalLayers;
  }
  return props;
}

/** The row strip's optional character width and side margin props. */
function rowSizingProps(options: ReadOnlySurfaceOptions): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  if (options.rowCharWidth !== undefined) props.charWidth = options.rowCharWidth;
  if (options.rowMarginWidth !== undefined) props.marginWidth = options.rowMarginWidth;
  return props;
}

/** The search-layer prop, omitted exactly when the caller passed none. */
function searchLayerProps(searchLayers: readonly unknown[] | undefined): Record<string, unknown> {
  return searchLayers === undefined ? {} : { searchLayers };
}

/**
 * The mount's mutable layer-channel state. Extracted so the mount itself does
 * not carry the option-defaulting branches; an absent `selectionLayers` is the
 * empty array, an absent `searchLayers` stays absent (no prop at all).
 */
function initialLayerState(options: ReadOnlySurfaceOptions): {
  readonly selectionLayers: readonly unknown[];
  readonly searchLayers: readonly unknown[] | undefined;
} {
  const selectionLayers = options.selectionLayers;
  return {
    selectionLayers: selectionLayers === undefined ? [] : selectionLayers,
    searchLayers: options.searchLayers,
  };
}

/**
 * The fork's filtered cutsites for the current enzyme selection, or undefined
 * when no selection is supplied or the selection is empty. The selection is
 * written with OVE's own `filterEnzymes` action first, so its selector filters
 * the same list the main surface uses.
 */
function cutsitesForSelection(
  store: Store<unknown, AnyAction>,
  editorName: string,
  mapEnzymes: readonly string[] | undefined,
): readonly unknown[] | undefined {
  if (mapEnzymes === undefined) return undefined;
  const filterEnzymes = oveActions["filteredRestrictionEnzymesUpdate"];
  if (filterEnzymes !== undefined) {
    store.dispatch(filterEnzymes(enzymeFilterOptions(mapEnzymes), { editorName }));
  }
  if (mapEnzymes.length === 0) return undefined;
  const root = store.getState() as {
    readonly VectorEditor?: Readonly<Record<string, unknown>>;
  };
  const editorState = root.VectorEditor?.[editorName];
  if (editorState === undefined) return undefined;
  return selectors.filteredCutsitesSelector(editorState).cutsitesArray;
}

/** True when two visibility records carry the same flags. */
function sameVisibility(
  left: Readonly<Record<string, boolean>> | undefined,
  right: Readonly<Record<string, boolean>> | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => right[key] === left[key]);
}

/**
 * Mount the pinned fork's map or row view into ``host`` over one already
 * projected snapshot. The returned handle owns the store, the React root and
 * the host markers; ``unmount`` releases them and refuses later updates.
 */
export function mountReadOnlySurface(
  host: HTMLElement,
  options: ReadOnlySurfaceOptions,
): ReadOnlySurfaceHandle {
  assertMountInput(options);
  const { surfaceId, presentation } = options;
  const passive = options.passive === true;
  const editorName = readOnlyEditorName(surfaceId);
  const sequenceData = options.sequenceData;
  const length = sequenceData.sequence.length;
  // Reason: the biological topology comes from the snapshot, never the display
  // orientation, so a wrapped selection is refused by name on a linear molecule.
  const topology: "linear" | "circular" = sequenceData.circular ? "circular" : "linear";
  const panel: OvePanel =
    presentation === "rows" ? "sequence" : mapPanelForTopology(topology, options.orientation);

  let selection: AdapterSelection | null = options.selection ?? null;
  let highlightLayers: readonly OveHighlightLayer[] = sanitizeHighlightLayers(
    options.highlightLayers ?? [],
    length,
  );
  let display: MapDisplayOptions = options.display ?? DEFAULT_MAP_DISPLAY;
  let viewOptions: ViewOptions = options.viewOptions ?? DEFAULT_VIEW_OPTIONS;
  let width = Math.floor(options.width);
  let height = Math.floor(options.height);
  let annotationVisibilityOverride = options.annotationVisibility;
  let annotationLabelVisibilityOverride = options.annotationLabelVisibility;
  let mapEnzymes: readonly string[] | undefined = options.mapEnzymes;
  let cutsites: readonly unknown[] | undefined;
  const layerState = initialLayerState(options);
  let selectionLayers: readonly unknown[] = layerState.selectionLayers;
  let searchLayers: readonly unknown[] | undefined = layerState.searchLayers;

  /**
   * The geometry profile with the caller's partial visibility records merged
   * over it, plus the read-only view's typography and opt-in label profile.
   */
  const resolvePresentation = (): ReadOnlyPanelPresentation =>
    readOnlyPanelPresentation({
      panel,
      name: sequenceData.name,
      viewOptions,
      display,
      interactive: !passive,
      annotationVisibility: annotationVisibilityOverride,
      annotationLabelVisibility: annotationLabelVisibilityOverride,
      fullOuterAnnotationLabels: options.fullOuterAnnotationLabels,
      mapEnzymes,
    });

  const refuse = (error: OveConversionError): void => {
    options.onGestureRefusal?.({ code: error.code, message: error.message });
  };

  // Reason: the display copy is a shallow spread with only the display shape
  // (and the derived enzyme sites) replaced; the input snapshot is never
  // mutated. A wrapped selection still draws on the linear panels because the
  // fork splits a `start > end` pair by shape, not by the molecule flag.
  const storeSequenceData = (): OveSequenceData =>
    panel === "circular" ? sequenceData : { ...sequenceData, circular: false };
  const displayCopy = (): OveSequenceData => {
    const base = storeSequenceData();
    return cutsites === undefined ? base : ({ ...base, cutsites } as unknown as OveSequenceData);
  };

  // Reason: an invalid initial selection is refused by code and the surface
  // still renders, instead of a mount that throws after the React tree exists.
  try {
    projectSelection(selection, length, topology);
  } catch (error) {
    if (error instanceof OveConversionError) {
      refuse(error);
      selection = null;
    } else {
      throw error;
    }
  }

  /**
   * A gesture selection layer. The fork's exact `(-1, -1)` is its synthetic
   * clear, fired whenever a caret replaces a range, so it is not reported and
   * never wipes a just-reported caret/range; anything else converts by the
   * shared rules and a malformed value is refused.
   */
  const reportSelectionLayer = (layer: OveSelectionLayer | null): void => {
    if (layer === null || isSyntheticClearLayer(layer)) return;
    try {
      options.onSelectionChange?.(selectionGestureFromOve(layer, length, topology));
    } catch (error) {
      if (error instanceof OveConversionError) {
        refuse(error);
        return;
      }
      throw error;
    }
  };

  /** A gesture caret, validated through the shared conversion. */
  const reportCaret = (caret: number): void => {
    try {
      const gesture = caretGestureFromOve(caret, length, topology);
      if (gesture !== null) options.onSelectionChange?.(gesture);
    } catch (error) {
      if (error instanceof OveConversionError) {
        refuse(error);
        return;
      }
      throw error;
    }
  };

  /**
   * The annotation channel. The override consumes the event (the fork's own
   * default would write the annotation's span into the selection) and reports
   * the canonical span or stable id only, so it never clobbers a selection.
   */
  const annotationClick = (input: OveAnnotationGestureInput): void => {
    input.event?.preventDefault?.();
    input.event?.stopPropagation?.();
    options.onAnnotationClick?.(annotationGestureFromOve(input, length));
  };

  /**
   * Shift-extend on the row strip. The bare `RowView` has no interaction
   * wrapper to supply the wrap-aware extend rule, so the wizard's selectable
   * canvas rule is wired here against this surface's controlled selection.
   */
  const updateSelectionOrCaret = (shiftHeld: boolean, caret: number): void => {
    let gesture: AdapterSelection | null;
    try {
      gesture = caretGestureFromOve(caret, length, topology);
    } catch (error) {
      if (error instanceof OveConversionError) {
        refuse(error);
        return;
      }
      throw error;
    }
    if (gesture === null || gesture.kind !== "caret") return;
    if (shiftHeld) {
      const extended = extendSingleRangeForShift(selection, gesture.position, length);
      if (extended !== null) {
        options.onSelectionChange?.({ kind: "ranges", spans: [extended] });
        return;
      }
    }
    options.onSelectionChange?.(gesture);
  };

  // Reason: capture the host's prior tabindex and markers so dispose restores
  // them instead of leaving this mount's values behind.
  const previousTabIndex = host.getAttribute("tabindex");
  const previousMarkers = {
    surfaceId: host.dataset["oveReadOnlySurfaceId"],
    editorName: host.dataset["oveReadOnlyEditorName"],
    presentation: host.dataset["oveReadOnlyPresentation"],
  };
  host.dataset["oveReadOnlySurfaceId"] = surfaceId;
  host.dataset["oveReadOnlyEditorName"] = editorName;
  host.dataset["oveReadOnlyPresentation"] = presentation;
  // Reason: the bare fork views render no focusable node of their own, so an
  // interactive mount makes the host the programmatic focus target. A passive
  // mount stays untracked, like the static previews.
  if (!passive) host.tabIndex = -1;

  const store: Store<unknown, AnyAction> = makeStore();

  const seedEditor = (): void => {
    const resolved = resolvePresentation();
    updateEditor(store, editorName, {
      sequenceData: storeSequenceData(),
      readOnly: true,
      annotationVisibility: resolved.annotationVisibility,
      annotationLabelVisibility: resolved.annotationLabelVisibility,
      ...resolved.editorProps,
    });
  };

  const refreshCutsites = (): void => {
    cutsites = cutsitesForSelection(store, editorName, mapEnzymes);
  };

  // Reason: seed the sequence and resolved profile in one pass; every
  // updateEditor call that carries sequenceData tidies every annotation, so a
  // separate bare sequence seed before the enzyme filter would repeat that work.
  // The filter selector reads the sequence state this seed already stores.
  seedEditor();
  refreshCutsites();

  const root: Root = createRoot(host);

  const render = (): void => {
    const resolved = resolvePresentation();
    const projected = projectSelection(selection, length, topology);
    // Reason: the caller's verbatim layers ride the same selection channel as
    // the projected selection and the sanitized highlights, appended after
    // them, so a highlight can never displace a selection and a caller layer
    // keeps the exact order it was composed in.
    const additionalLayers = [
      ...mergeSelectionLayers(
        projected.additionalSelectionLayers,
        sanitizeHighlightLayers(highlightLayers, length),
      ),
      ...selectionLayers,
    ];
    const shared: Record<string, unknown> = {
      editorName,
      sequenceData: displayCopy(),
      annotationVisibility: resolved.annotationVisibility,
      annotationLabelVisibility: resolved.annotationLabelVisibility,
      width,
      height,
      readOnly: true,
      ...resolved.viewProps,
      ...presentationLayerProps(projected, additionalLayers),
      caretPosition: projected.caretPosition,
      ...searchLayerProps(searchLayers),
    };
    const rowSizing = rowSizingProps(options);
    let view;
    if (presentation === "rows") {
      view = passive ? (
        <RowView {...shared} {...rowSizing} noInteractions hideName />
      ) : (
        <RowView
          {...shared}
          {...rowSizing}
          selectionLayerUpdate={reportSelectionLayer}
          caretPositionUpdate={reportCaret}
          updateSelectionOrCaret={updateSelectionOrCaret}
          // Reason: the bare RowView does not wrap its click handler, so its
          // drag guard is wired explicitly, as the wizard's canvas does.
          editorClicked={guardedEditorClicked}
          featureClicked={annotationClick}
          primerClicked={annotationClick}
        />
      );
    } else if (passive) {
      view = (
        <SimpleCircularOrLinearView
          {...shared}
          withSelectionEnabled
          noInteractions
          hideName={options.showName !== true}
          noWarnings
        />
      );
    } else {
      // Reason: `withSelectionEnabled` makes the fork honour the controlled
      // `selectionLayer` prop and `withCaretEnabled` lets a caret click reach
      // `caretPositionUpdate`. The map caret stays report-only: the fork renders
      // its internal caret state, which a `caretPositionUpdate` prop replaces.
      // The circular map mounts `CircularView` directly because
      // `SimpleCircularOrLinearView` forces smart label radius, which changes
      // the viewBox and visibly resizes the ring while rotating.
      const interactiveMapProps = {
        ...shared,
        withSelectionEnabled: true,
        withCaretEnabled: true,
        noWarnings: true,
        selectionLayerUpdate: reportSelectionLayer,
        caretPositionUpdate: reportCaret,
        featureClicked: annotationClick,
        primerClicked: annotationClick,
        partClicked: annotationClick,
      };
      view =
        panel === "circular" ? (
          <ReadOnlyCircularView {...interactiveMapProps} />
        ) : (
          <SimpleCircularOrLinearView {...interactiveMapProps} />
        );
    }
    root.render(
      width > 0 && height > 0 ? (
        <Provider store={store}>{view}</Provider>
      ) : (
        <Provider store={store}>{null}</Provider>
      ),
    );
  };

  render();
  const disposeAxisLabels = applyCircularAxisLabelDeclutter(host);

  let unmounted = false;

  const assertMounted = (operation: string): void => {
    if (unmounted) {
      throw new ReadOnlySurfaceDisposedError(surfaceId, operation);
    }
  };

  /**
   * The presentation deltas that are not the selection or the geometry: the
   * caller's visibility overrides, enzyme selection and verbatim layer
   * channels. A field left out of the delta keeps its current value.
   */
  let storeDirty = false;
  const applyPresentationDeltas = (delta: ReadOnlySurfaceUpdate): void => {
    if (
      delta.annotationVisibility !== undefined &&
      !sameVisibility(delta.annotationVisibility, annotationVisibilityOverride)
    ) {
      annotationVisibilityOverride = delta.annotationVisibility;
      storeDirty = true;
    }
    if (
      delta.annotationLabelVisibility !== undefined &&
      !sameVisibility(delta.annotationLabelVisibility, annotationLabelVisibilityOverride)
    ) {
      annotationLabelVisibilityOverride = delta.annotationLabelVisibility;
      storeDirty = true;
    }
    if (delta.mapEnzymes !== undefined && !sameEnzymeSelection(delta.mapEnzymes, mapEnzymes)) {
      mapEnzymes = delta.mapEnzymes;
      refreshCutsites();
      storeDirty = true;
    }
    if (delta.selectionLayers !== undefined) selectionLayers = delta.selectionLayers;
    if (delta.searchLayers !== undefined) searchLayers = delta.searchLayers;
  };

  return {
    surfaceId,
    editorName,
    presentation,
    update(delta: ReadOnlySurfaceUpdate): void {
      assertMounted("update");
      storeDirty = false;
      if (delta.selection !== undefined) {
        try {
          projectSelection(delta.selection, length, topology);
        } catch (error) {
          if (error instanceof OveConversionError) {
            refuse(error);
            return;
          }
          throw error;
        }
        selection = delta.selection;
      }
      if (delta.highlightLayers !== undefined) {
        highlightLayers = delta.highlightLayers;
      }
      if (delta.display !== undefined && delta.display !== display) {
        display = delta.display;
        storeDirty = true;
      }
      if (delta.viewOptions !== undefined && delta.viewOptions !== viewOptions) {
        viewOptions = delta.viewOptions;
        storeDirty = true;
      }
      applyPresentationDeltas(delta);
      if (storeDirty) seedEditor();
      width = resolvedDimension(delta.width, width);
      height = resolvedDimension(delta.height, height);
      render();
    },
    focus(): boolean {
      assertMounted("focus");
      const wrapper = host.querySelector<HTMLElement>(".veVectorInteractionWrapper");
      const target =
        wrapper ?? host.querySelector<HTMLElement>('[tabindex]:not([tabindex="-1"])') ?? host;
      target.focus();
      return document.activeElement === target;
    },
    unmount(): void {
      if (unmounted) return;
      unmounted = true;
      disposeAxisLabels();
      root.unmount();
      restoreDataset(host.dataset, "oveReadOnlySurfaceId", previousMarkers.surfaceId);
      restoreDataset(host.dataset, "oveReadOnlyEditorName", previousMarkers.editorName);
      restoreDataset(host.dataset, "oveReadOnlyPresentation", previousMarkers.presentation);
      if (previousTabIndex === null) host.removeAttribute("tabindex");
      else host.setAttribute("tabindex", previousTabIndex);
    },
  };
}
