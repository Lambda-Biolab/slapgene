/**
 * The Product step's proposed-product preview.
 *
 * Before creation the step showed text only, so the map appeared after the
 * document existed. This renders the product a run returned *and* the payload
 * the create channel will receive: it takes the same `CreateDocumentPayload`
 * values (residues, topology, remapped features, designed primers) and projects
 * them into one read-only map. There is no second approximation to disagree
 * with creation, because the preview and the create call read one payload.
 *
 * The junctions are the ones the JunctionPanel already shows, on the same
 * product coordinates: each junction's published windows are drawn and its
 * position is a point mark. Nothing here re-derives a boundary.
 *
 * The map is the pinned OVE surface inside the shared `SelectableWorkspace`,
 * with the Product label, toolbar and compatibility facts preserved.
 */
import { useMemo, type JSX, type ReactNode } from "react";
import type { CreateDocumentPayload } from "../../../../shared/ipc";
import {
  type MapDisplayKey,
  type MapDisplayOptions,
  type MapOrientation,
} from "@slapgene/ove-adapter";

import "./product-preview.css";

import type { GibsonProductJunction, WorkspaceRow } from "../../assembly-workspace-model";
import { useViewerControls, type ViewerControlsState } from "../PlasmidViewControls";
import { SelectableWorkspace } from "./SelectableWorkspace";
import {
  previewAnnotationLabelVisibility,
  staticPreviewUnsupportedDisplay,
  type StaticMapHighlightGroup,
  type StaticMapMarker,
  type StaticMapSite,
} from "../StaticMapPreview";
import { cutSiteMarkers, isDenseSiteSet } from "../map-selection-layers";
import { PREVIEW_TOKENS, featureSpanLabels, productPreviewDocument } from "./gibson-preview-model";

const EMPTY_WORKSPACE_ROWS: readonly WorkspaceRow[] = [];
const ignoreSelectionChange = (): void => undefined;
const ignoreSelectionRefused = (): void => undefined;

export interface ProductPreviewProps {
  /**
   * The exact payload `create()` submits. Null renders `emptyReason`; the host
   * hoists the projection so the preview and the create call share one value.
   */
  readonly payload: CreateDocumentPayload | null;
  /** The junction model the JunctionPanel renders; windows and positions. */
  readonly junctions?: readonly GibsonProductJunction[];
  /** Map orientation override; otherwise the preview's own persisted choice. */
  readonly orientation?: MapOrientation;
  /** The shared Display checks; absent means the preview's own defaults. */
  readonly display?: MapDisplayOptions;
  /**
   * Caller-supplied restriction enzyme names already resolved from the product
   * sites. Absent or empty draws no enzyme layer; never an implicit all-enzyme
   * search or a fabricated site.
   */
  readonly mapEnzymes?: readonly string[] | undefined;
  /** Real site occurrences for the accessible dense legend and site callouts. */
  readonly sites?: readonly StaticMapSite[] | undefined;
  /** Selected/preparation site occurrences emphasized on the map. */
  readonly selectedSiteKeys?: readonly string[] | undefined;
  /** Select one site occurrence from the accessible legend. */
  readonly onSiteSelect?: ((key: string) => void) | undefined;
  /** Selected/current junction identities whose map callout claims the first free slot. */
  readonly selectedMarkerIds?: readonly string[] | undefined;
  /**
   * Opt a circular preview into full outer annotation labels. Absent or false
   * keeps the default label rendering for other assembly hosts.
   */
  readonly fullOuterAnnotationLabels?: boolean;
  /** Suppress label groups while retaining their drawn product shapes. */
  readonly annotationLabelVisibility?: Readonly<Record<string, boolean>> | undefined;
  readonly label?: string;
  /** Prefix for `-canvas` and `-empty`; default below. */
  readonly testId?: string;
  /** Optional host tabs/controls rendered inside the shared workspace strip. */
  readonly stripLeading?: ReactNode | undefined;
  /** Optional host selection summary rendered inside the shared workspace strip. */
  readonly stripStatus?: { readonly testId: string; readonly text: string } | undefined;
  /**
   * Kept for callers: the embedded workspace fills its map frame; a linear
   * map starts at 160 px when filled and 128 px at its intrinsic floor.
   */
  readonly fill?: boolean;
  /** A named, inert reason no product is proposed yet. */
  readonly emptyReason?: string | null;
  /**
   * Extra highlight passes drawn after the junction windows, e.g. the
   * inspector's selected feature or primer. Absent leaves the map exactly as
   * the junction projection drew it.
   */
  readonly selectionHighlight?: readonly StaticMapHighlightGroup[];
  /**
   * The map's one open action, keyed by identity (CU11). Present, each drawn
   * junction marker is a pointer target for the same shared junction detail its
   * legend entry opens, and the legend action's own test ID is recorded as the
   * opener so Back restores focus to that accessible equivalent. Absent, the
   * map stays the passive drawing it always was and the markers are inert.
   */
  readonly onOpenJunction?: ((id: string, openerTestid: string) => void) | undefined;
  /** Optional test id for the accessible opener that mirrors a map marker. */
  readonly markerOpenerTestId?: ((junction: GibsonProductJunction) => string) | undefined;
}

// eslint-disable-next-line complexity -- one preview owns viewer state, fit identity, shared toolbar, layers and marker props
export function ProductPreview({
  payload,
  junctions = [],
  orientation,
  display,
  mapEnzymes,
  sites,
  selectedSiteKeys,
  onSiteSelect,
  selectedMarkerIds,
  fullOuterAnnotationLabels,
  annotationLabelVisibility,
  label = "Proposed product",
  testId = "assembly-product-preview",
  stripLeading,
  stripStatus,
  fill = false,
  emptyReason = null,
  selectionHighlight,
  onOpenJunction,
  markerOpenerTestId,
}: ProductPreviewProps): JSX.Element {
  const topology = previewTopology(payload);
  const [controls] = useViewerControls(`preview:${testId}`, topology);
  const { orientation: resolvedOrientation, display: resolvedDisplay } = resolvedView(
    orientation,
    display,
    controls,
  );

  const document = useMemo(
    () => (payload === null ? null : productPreviewDocument(payload)),
    [payload],
  );
  const siteDense = useMemo(
    () => sites !== undefined && sites.length > 0 && isDenseSiteSet(sites),
    [sites],
  );
  const labelVisibility = previewAnnotationLabelVisibility(
    resolvedDisplay,
    circularLabelVisibility(resolvedOrientation, annotationLabelVisibility),
    {
      panel: resolvedOrientation === "circular" ? "circular" : "rail",
      mapEnzymes,
    },
  );
  const workspaceLabelVisibility = siteDense
    ? { ...labelVisibility, cutsites: false }
    : labelVisibility;
  const junctionWindows = useMemo(
    () => junctions.flatMap((junction) => junction.windows),
    [junctions],
  );

  if (payload === null || document === null) {
    return <EmptyPreview testId={testId} emptyReason={emptyReason} />;
  }

  const features = payload.features ?? [];
  const primers = payload.primers ?? [];
  const groups = productHighlightGroups(junctionWindows, selectionHighlight);
  const markerProps = productMarkerProps(
    junctions,
    onOpenJunction,
    testId,
    selectedMarkerIds,
    markerOpenerTestId,
  );
  const labelText = `${label} · ${payload.name}`;
  const workspaceTitle = `${labelText} · ${payload.residues.length.toLocaleString("en-US")} bp · ${payload.topology}`;
  const measureData = productMeasureData(
    payload,
    features.length,
    primers.length,
    junctions.length,
  );
  const canvasCompatData: Readonly<Record<string, string | number>> = {
    ...measureData,
    "preview-topology": document.topology,
    "preview-length": document.residues.length,
    "preview-orientation": resolvedOrientation,
    "preview-fill": fill ? "true" : "false",
    "site-labels": siteDense ? "disclosed" : "ove",
    "site-marker-count": cutSiteMarkers(sites, selectedSiteKeys, document.residues.length).length,
  };

  return (
    <div
      className="assembly-preview"
      data-testid={`${testId}-frame`}
      data-topology={payload.topology}
      data-primer-labels={primerLabelsAttribute(labelVisibility)}
      data-display-features={resolvedDisplay.showFeatures ? "true" : "false"}
      data-display-primers={resolvedDisplay.showPrimers ? "true" : "false"}
      data-display-style={resolvedOrientation === "circular" ? "circular" : "horizontal"}
    >
      <div className="assembly-preview__stage">
        <SelectableWorkspace
          testId={testId}
          document={document}
          selection={null}
          onSelectionChange={ignoreSelectionChange}
          onSelectionRefused={ignoreSelectionRefused}
          sites={EMPTY_WORKSPACE_ROWS}
          sitesReason={null}
          title={workspaceTitle}
          minHeight={resolvedOrientation === "linear" ? (fill ? 160 : 128) : 0}
          hideViewTabs
          showSiteLegend={false}
          stripLeading={stripLeading}
          stripStatus={stripStatus}
          controlsKey={`preview:${testId}`}
          orientationOverride={orientation}
          displayOverride={display}
          mapEnzymes={mapEnzymes ?? []}
          mapSites={sites ?? []}
          selectedSiteKeys={selectedSiteKeys}
          onSiteSelect={onSiteSelect}
          annotationLabelVisibility={workspaceLabelVisibility}
          displayUnsupported={productUnsupportedDisplay(mapEnzymes)}
          markers={markerProps.markers}
          onMarkerSelect={markerProps.onMarkerSelect}
          markerSelectionScope={markerProps.markerSelectionScope}
          fullOuterAnnotationLabels={fullOuterAnnotationLabels}
          highlightGroups={groups}
          canvasDataAttributes={canvasCompatData}
        />
      </div>
    </div>
  );
}

/**
 * The Product preview's Display reasons: enzymes are live only for a supplied
 * non-empty enzyme set; everything else inherits the shared viewer's honest
 * layer availability.
 */
function productUnsupportedDisplay(
  mapEnzymes: readonly string[] | undefined,
): Partial<Record<MapDisplayKey, string>> {
  if (mapEnzymes === undefined) return staticPreviewUnsupportedDisplay({});
  const hasEnzymes = mapEnzymes.length > 0;
  return staticPreviewUnsupportedDisplay({
    hasEnzymes,
    ...(hasEnzymes ? {} : { enzymesReason: "No enzyme sites are supplied for this preview." }),
  });
}

/** Suppress configured product label groups only on the circular map. */
function circularLabelVisibility(
  orientation: MapOrientation,
  labels: Readonly<Record<string, boolean>> | undefined,
): Readonly<Record<string, boolean>> | undefined {
  return orientation === "circular" ? labels : undefined;
}

/** One marker the dense-map stylesheet can scope its primer-label rule to. */
function primerLabelsAttribute(
  labels: Readonly<Record<string, boolean>> | undefined,
): "hidden" | undefined {
  return labels?.["primers"] === false ? "hidden" : undefined;
}

/** The product's topology, defaulting to linear before a payload exists. */
function previewTopology(payload: ProductPreviewProps["payload"]): "linear" | "circular" {
  return payload?.topology ?? "linear";
}

/** The facts the canvas exposes as data attributes, including linear free ends. */
function productMeasureData(
  payload: NonNullable<ProductPreviewProps["payload"]>,
  featureCount: number,
  primerCount: number,
  junctionCount: number,
): Readonly<Record<string, string | number>> {
  const base = {
    topology: payload.topology,
    "product-length": payload.residues.length,
    "feature-count": featureCount,
    "primer-count": primerCount,
    "feature-spans": featureSpanLabels(payload.features ?? []).join(","),
    "junction-count": junctionCount,
  };
  return payload.topology === "linear" ? { ...base, "free-ends": "2" } : base;
}

/** The orientation and Display options the controls publish unless overridden. */
function resolvedView(
  orientation: ProductPreviewProps["orientation"],
  display: MapDisplayOptions | undefined,
  controls: ViewerControlsState,
): {
  readonly orientation: ViewerControlsState["orientation"];
  readonly display: MapDisplayOptions;
} {
  return {
    orientation: orientation ?? controls.orientation,
    display: display ?? controls.display,
  };
}

/** The inert empty state: no product is proposed yet. */
function EmptyPreview({
  testId,
  emptyReason,
}: {
  readonly testId: string;
  readonly emptyReason: string | null;
}): JSX.Element {
  return (
    <div className="assembly-preview" data-testid={testId}>
      <p className="modal__hint" data-testid={`${testId}-empty`}>
        {emptyReason ?? "No product is proposed yet."}
      </p>
    </div>
  );
}

/**
 * The map's highlight passes: the junction windows first, then any host
 * selection pass (e.g. the inspector's chosen feature). An absent selection
 * leaves the junction-only projection exactly as before.
 */
function productHighlightGroups(
  windows: readonly { readonly start: number; readonly end: number }[],
  selection: readonly StaticMapHighlightGroup[] | undefined,
): readonly StaticMapHighlightGroup[] {
  return [...junctionGroups(windows), ...(selection ?? [])];
}

/** The junction windows as one highlight group, or none when there is no junction. */
function junctionGroups(
  windows: readonly { readonly start: number; readonly end: number }[],
): readonly {
  readonly spans: readonly { readonly start: number; readonly end: number }[];
  readonly token: string;
  readonly className: string;
}[] {
  if (windows.length === 0) return [];
  return [
    {
      spans: windows,
      token: PREVIEW_TOKENS.junction,
      className: "gibson-preview--junction-window",
    },
  ];
}

/**
 * One marker gesture -> the shared junction open, keyed by the marker's own
 * identity. The legend entry for the same junction is the opener, so Back
 * restores focus to the accessible equivalent of the drawn mark. Absent when
 * the host supplies no open action: the markers stay drawings.
 */
function markerOpenHandler(
  junctions: readonly GibsonProductJunction[],
  onOpenJunction: ((id: string, openerTestid: string) => void) | undefined,
  testId: string,
  markerOpenerTestId: ((junction: GibsonProductJunction) => string) | undefined,
): ((id: string) => void) | undefined {
  if (onOpenJunction === undefined) return undefined;
  return (id: string): void => {
    const junction = junctions.find((entry) => entry.id === id);
    if (junction === undefined) return;
    const opener =
      markerOpenerTestId?.(junction) ?? `${testId}-junction-open-${String(junction.index)}`;
    onOpenJunction(junction.id, opener);
  };
}

/** Bind the drawn markers and their activation to the same published candidate. */
function productMarkerProps(
  junctions: readonly GibsonProductJunction[],
  onOpenJunction: ((id: string, openerTestid: string) => void) | undefined,
  testId: string,
  selectedMarkerIds: readonly string[] | undefined,
  markerOpenerTestId: ((junction: GibsonProductJunction) => string) | undefined,
) {
  return {
    markers: junctionMarkers(junctions, selectedMarkerIds),
    onMarkerSelect: markerOpenHandler(junctions, onOpenJunction, testId, markerOpenerTestId),
    markerSelectionScope: junctions[0]?.evidence?.candidateKey,
  };
}

/**
 * One marker per junction the science placed on the product, carrying the
 * junction's own id so the map marker and the legend entry name one identity.
 * A junction without a published position draws no marker and is therefore
 * never a pointer target. A selected/current junction identity is marked
 * priority so its callout keeps the first collision-free slot.
 */
function junctionMarkers(
  junctions: readonly GibsonProductJunction[],
  selectedMarkerIds: readonly string[] | undefined,
): readonly StaticMapMarker[] {
  const selected = new Set(selectedMarkerIds ?? []);
  return junctions.flatMap((junction) =>
    junction.position === null
      ? []
      : [
          {
            position: junction.position,
            token: PREVIEW_TOKENS.junction,
            className: "gibson-preview--junction",
            id: junction.id,
            label: `J${String(junction.index + 1)}`,
            ...(selected.has(junction.id) ? { priority: true, selected: true } : {}),
          },
        ],
  );
}
