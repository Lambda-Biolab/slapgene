/**
 * Adapter-owned geometry configuration for the pinned OVE panels.
 *
 * The adapter, not OVE, decides which annotation layers, rulers and labels a
 * panel renders. Everything here is an OVE prop value: the pinned fork draws it,
 * the adapter only configures it. The shell's three documented view toggles
 * override the two label groups and the sequence complement strand on top of the
 * pinned profile; no toggle hides a rendered node. Keeping the values in one
 * module means the map, sequence and linear panels cannot drift apart and the
 * E2E suite can assert the same profile the surface mounts.
 *
 * The configuration targets the documented map, sequence and linear panel
 * structure only; it makes no pixel-sampling or visual-parity claim.
 */

export type OvePanel = "circular" | "sequence" | "rail";

/**
 * How a map is drawn, independent of the molecule's topology.
 *
 * SnapGene's map tabs carry a circular/linear segmented control; the choice is
 * a view of the same document, so `circular` means the circular panel and
 * `linear` means the pinned fork's LinearView. It never edits topology.
 */
export type MapOrientation = "circular" | "linear";

/**
 * The Display menu's check state, mapped one to one onto OVE visibility keys.
 *
 * The flags are a view configuration, not document state: `panelGeometry`
 * turns them into `annotationVisibility`/`annotationLabelVisibility` props.
 * Defaults reproduce the render before the menu existed (restriction sites,
 * features and primers drawn; ORFs and base colours off).
 */
export interface MapDisplayOptions {
  /** `annotationVisibility.cutsites` plus the cut-site label group. */
  readonly showEnzymes: boolean;
  /** `annotationVisibility.features` plus the feature label group. */
  readonly showFeatures: boolean;
  /** `annotationVisibility.primers` plus the primer label group. */
  readonly showPrimers: boolean;
  /** `annotationVisibility.orfs`; the map draws no translation lanes. */
  readonly showTranslationsAndOrfs: boolean;
  /** `annotationVisibility.dnaColors`. */
  readonly showColors: boolean;
  /** The map's base-pair numbering (`annotationVisibility.axisNumbers`). */
  readonly showLocations: boolean;
}

export const DEFAULT_MAP_DISPLAY: MapDisplayOptions = Object.freeze({
  showEnzymes: true,
  showFeatures: true,
  showPrimers: true,
  showTranslationsAndOrfs: false,
  showColors: false,
  showLocations: true,
});

/** The Display menu's items, in SnapGene's order. */
export type MapDisplayKey =
  | "enzymes"
  | "features"
  | "primers"
  | "translationsAndOrfs"
  | "colors"
  | "locations";

export interface MapDisplayItem {
  readonly key: MapDisplayKey;
  readonly label: string;
  /** The OVE prop the item sets, or null when the pinned fork has none. */
  readonly oveTarget: string | null;
  /** Extra explanation for a supported item whose meaning is narrower. */
  readonly hint: string | null;
  /**
   * Why an item cannot be honoured, or null when the fork has a real option.
   * The shell renders a non-null reason as a disabled menu item instead of a
   * toggle that would draw nothing.
   */
  readonly unsupportedReason: string | null;
}

/**
 * Every item the reviewed Display menu shows, with the pinned fork's answer.
 *
 * `Show Locations` is the only item without a matching OVE layer: the fork
 * renders feature, primer and cut-site labels and nothing that draws a bare
 * location string, so the item is inert by name rather than faked.
 */
export const DISPLAY_MENU_ITEMS: readonly MapDisplayItem[] = Object.freeze([
  {
    key: "enzymes",
    label: "Show Enzymes",
    oveTarget: "annotationVisibility.cutsites",
    hint: null,
    unsupportedReason: null,
  },
  {
    key: "features",
    label: "Show Features",
    oveTarget: "annotationVisibility.features",
    hint: null,
    unsupportedReason: null,
  },
  {
    key: "primers",
    label: "Show Primers",
    oveTarget: "annotationVisibility.primers",
    hint: null,
    unsupportedReason: null,
  },
  {
    key: "translationsAndOrfs",
    label: "Show Translations and ORFs",
    oveTarget: "annotationVisibility.orfs",
    hint: "The map draws open reading frames as ORF arcs; translation lanes belong to the Sequence view.",
    unsupportedReason: null,
  },
  {
    key: "colors",
    label: "Show Colors",
    oveTarget: "annotationVisibility.dnaColors",
    hint: "Colours the sequence bases the fork draws; it has no toggle for feature fills, which are always drawn.",
    unsupportedReason: null,
  },
  {
    key: "locations",
    label: "Show Locations",
    oveTarget: "annotationVisibility.axisNumbers",
    hint: "The base-pair numbers along the map axis.",
    unsupportedReason: null,
  },
]);

/**
 * The documented view toggles a user can change.
 *
 * Field names match the persisted preference group in
 * `apps/desktop/src/shared/view-options.ts`, so the settings values reach this
 * module without a translation table. A toggle is only ever expressed as an OVE
 * prop value here; nothing hides or removes rendered nodes.
 */
export interface ViewOptions {
  /** Draw feature name labels on every panel. */
  readonly showFeatureLabels: boolean;
  /** Draw restriction-site name labels on every panel. */
  readonly showCutsiteLabels: boolean;
  /** Draw the complement strand in the sequence panel. */
  readonly showReverseStrand: boolean;
}

/** Today's render: both label groups and the sequence complement strand drawn. */
export const DEFAULT_VIEW_OPTIONS: ViewOptions = Object.freeze({
  showFeatureLabels: true,
  showCutsiteLabels: true,
  showReverseStrand: true,
});

/**
 * The circular map's centre-title size for a name of this length.
 *
 * The pinned fork renders the circular name in a fixed 72.5 px box with a
 * three-line clamp and `word-break: break-all`. Instead of shrinking long
 * identifiers below a readable size, short names keep the fork's 14 px title
 * and longer names use one readable 12 px line truncated with an ellipsis; the
 * full identifier stays in the DOM, the title tooltip and the workspace's
 * accessible title. A supported `nameFontSizeCircularView` value is used so
 * the fork is not edited.
 */
function circularMapTitleFontSize(name: string): number {
  return name.trim().length <= 8 ? 14 : 12;
}

/**
 * Label size for read-only circular map previews.
 *
 * The pinned fork paints map labels at `labelSize * 1.75` px and spaces rows
 * by `labelSize * 2.4` px. Its editor profile keeps the fork's default 8
 * (14 px labels); the read-only previews use 7 (12.25 px) so annotated
 * preconditions with several short features keep every full label inside
 * the preview canvas without collision or truncation. The annotation fill
 * colours and layer visibility are untouched.
 */
const PREVIEW_MAP_LABEL_SIZE = 7;

interface MapPresentationTypography {
  readonly labelSize?: number;
  readonly nameFontSizeCircularView?: number;
}

/**
 * The presentation typography props for a read-only map panel. Only the
 * circular panel reads the label/title sizes; the rail and sequence panels
 * keep the pinned defaults.
 */
export function mapPresentationTypography(
  panel: OvePanel,
  name: string,
): MapPresentationTypography {
  if (panel !== "circular") return {};
  return {
    labelSize: PREVIEW_MAP_LABEL_SIZE,
    nameFontSizeCircularView: circularMapTitleFontSize(name),
  };
}

export interface PanelGeometryConfig {
  /** OVE `annotationVisibility` layers this panel shows. */
  readonly annotationVisibility: Readonly<Record<string, boolean>>;
  /** OVE `annotationLabelVisibility` label groups this panel shows. */
  readonly annotationLabelVisibility: Readonly<Record<string, boolean>>;
  /** Editor-level props applied with `updateEditor` (reducers merge them). */
  readonly editorProps: Readonly<Record<string, unknown>>;
  /** Extra props spread onto the active panel by the Editor. */
  readonly panelProps: Readonly<Record<string, unknown>>;
}

/**
 * A DNA map: circular arc features with direction, primer arcs, restriction
 * ticks plus labels, and the circular ruler. Translation lanes belong to the
 * sequence panel, so the map switches them off instead of stacking them around
 * the circle.
 */
const MAP_VISIBILITY = {
  caret: true,
  features: true,
  primers: true,
  cutsites: true,
  cutsitesInSequence: false,
  axis: true,
  axisNumbers: true,
  sequence: true,
  reverseSequence: false,
  dnaColors: false,
  translations: false,
  aminoAcidNumbers: false,
  cdsFeatureTranslations: false,
  orfs: false,
  parts: true,
  fivePrimeThreePrimeHints: false,
} as const;

/**
 * The graphical sequence view: both strands with a 5'/3' hint, the ruler and
 * numbering, restriction labels above the top strand, feature underlays, and
 * the core translation as one amino-acid lane aligned to its codons.
 */
const SEQUENCE_VISIBILITY = {
  caret: true,
  features: true,
  primers: true,
  cutsites: true,
  cutsitesInSequence: true,
  axis: true,
  axisNumbers: true,
  sequence: true,
  reverseSequence: true,
  dnaColors: false,
  translations: true,
  aminoAcidNumbers: true,
  cdsFeatureTranslations: false,
  orfs: false,
  parts: true,
  fivePrimeThreePrimeHints: true,
} as const;

/**
 * The compressed linear row: the same feature, primer and cutsite geometry as
 * the map, on one horizontal row that zooms and scrolls.
 */
const RAIL_VISIBILITY = {
  caret: true,
  features: true,
  primers: true,
  cutsites: true,
  cutsitesInSequence: false,
  axis: true,
  axisNumbers: true,
  sequence: true,
  reverseSequence: false,
  dnaColors: false,
  translations: false,
  aminoAcidNumbers: false,
  cdsFeatureTranslations: false,
  orfs: false,
  parts: true,
  fivePrimeThreePrimeHints: false,
} as const;

/**
 * OVE's label relaxer resolves collisions and groups high-priority labels. The
 * adapter leaves the fork's algorithm in charge; it only fixes the label size
 * so capture and test conditions are stable.
 */
const PANEL_LABELS = {
  features: true,
  primers: true,
  cutsites: true,
  parts: false,
  assemblyPieces: false,
  lineageAnnotations: false,
  warnings: false,
} as const;

/**
 * Default map restriction enzymes.
 *
 * SnapGene's map filter defaults to the curated "Unique 6+ Cutters" set, not to
 * every enzyme in the database. OVE's `single` filter means "cuts once" and
 * therefore includes hundreds of 4- and 6-base enzymes, which floods a small
 * map with labels. This list is the adapter's fallback for a mount that has no
 * shell selection; the desktop passes the session's selected enzymes, so the
 * map labels and the Enzymes view and digest come from one selection. This is a
 * view filter only: no enzyme, site or fragment is computed here.
 */
export const DEFAULT_MAP_ENZYMES: readonly string[] = [
  "AatII",
  "Acc65I",
  "AclI",
  "AfeI",
  "AflII",
  "AgeI",
  "ApaI",
  "ApaLI",
  "ApoI",
  "AscI",
  "AseI",
  "AsiSI",
  "AvrII",
  "BamHI",
  "BclI",
  "BglII",
  "BlpI",
  "BsaBI",
  "BspDI",
  "BspEI",
  "BspHI",
  "BsrGI",
  "BssHII",
  "BstBI",
  "BstEII",
  "BstXI",
  "BstZ17I",
  "Bsu36I",
  "ClaI",
  "DraI",
  "EagI",
  "EcoNI",
  "EcoRI",
  "EcoRV",
  "FseI",
  "FspI",
  "HincII",
  "HindIII",
  "HpaI",
  "KasI",
  "KpnI",
  "MfeI",
  "MluI",
  "NcoI",
  "NdeI",
  "NheI",
  "NotI",
  "NruI",
  "NsiI",
  "PacI",
  "PciI",
  "PmeI",
  "PmlI",
  "PpuMI",
  "PshAI",
  "PspOMI",
  "PstI",
  "PvuI",
  "PvuII",
  "RsrII",
  "SacI",
  "SacII",
  "SalI",
  "SbfI",
  "ScaI",
  "SfoI",
  "SgrAI",
  "SmaI",
  "SnaBI",
  "SpeI",
  "SphI",
  "SspI",
  "StuI",
  "SwaI",
  "XbaI",
  "XhoI",
  "XmaI",
];

/** OVE filter payload for an explicit enzyme selection. */
export function enzymeFilterOptions(
  names: readonly string[] = DEFAULT_MAP_ENZYMES,
): readonly { readonly value: string }[] {
  return names.map((value) => ({ value }));
}

/** True when two enzyme selections name the same enzymes in the same order. */
export function sameEnzymeSelection(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined) return false;
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

const CONFIG: Readonly<Record<OvePanel, PanelGeometryConfig>> = {
  circular: {
    annotationVisibility: MAP_VISIBILITY,
    annotationLabelVisibility: PANEL_LABELS,
    editorProps: {
      withRotateCircularView: true,
      withZoomCircularView: true,
      showCicularViewInternalLabels: false,
      labelSize: 8,
    },
    panelProps: {},
  },
  sequence: {
    annotationVisibility: SEQUENCE_VISIBILITY,
    annotationLabelVisibility: PANEL_LABELS,
    editorProps: {},
    panelProps: {},
  },
  rail: {
    annotationVisibility: RAIL_VISIBILITY,
    annotationLabelVisibility: PANEL_LABELS,
    editorProps: { withZoomLinearView: true },
    panelProps: {},
  },
};

/**
 * The map panel for a document's topology. OVE's `circular` panel draws a
 * circle unconditionally and raises its own "circular view with linear
 * sequence" warning, which is not a linear map; the pinned `rail` panel is
 * OVE's LinearView. A linear molecule therefore mounts LinearView as its map,
 * exactly as SnapGene's map view switches between plasmid and linear.
 */
export function mapPanelForTopology(
  topology: "linear" | "circular",
  orientation?: MapOrientation,
): "circular" | "rail" {
  switch (topology) {
    case "circular":
    case "linear":
      // The topology is validated before the view choice: an unknown molecule
      // shape is refused even when the caller also names an orientation.
      return mapPanelForOrientation(
        orientation ?? (topology === "circular" ? "circular" : "linear"),
      );
    default:
      // Reason: the two core topologies are the whole input domain. An
      // unexpected value must not fall through to a circle, which would draw
      // a plasmid map over a sequence of unknown shape.
      throw new Error(`Unknown topology ${String(topology)}: no OVE map panel is defined`);
  }
}

/**
 * The map panel for a user's circular/linear choice.
 *
 * The override is the whole input domain (`MapOrientation`); an unexpected
 * value from an untyped caller (a persisted string, a DOM dataset) is refused
 * rather than falling through to a circle.
 */
export function mapPanelForOrientation(orientation: MapOrientation): "circular" | "rail" {
  switch (orientation) {
    case "circular":
      return "circular";
    case "linear":
      return "rail";
    default:
      throw new Error(
        `Unknown map orientation ${String(orientation)}: no OVE map panel is defined`,
      );
  }
}

function mergedAnnotationVisibility(
  visibility: Readonly<Record<string, boolean>>,
  options: ViewOptions,
  display: MapDisplayOptions,
): Readonly<Record<string, boolean>> {
  return {
    ...visibility,
    // Reason: the complement strand is a sequence-row lane. A panel whose
    // profile does not draw it keeps its layout, so the toggle cannot add a
    // second strand to the map or the linear row.
    reverseSequence: visibility["reverseSequence"] === true ? options.showReverseStrand : false,
    // The Display menu can only turn a layer off that the panel already
    // draws: the map's single-strand, no-translation-lane profile stands.
    features: visibility["features"] === true && display.showFeatures,
    primers: visibility["primers"] === true && display.showPrimers,
    cutsites: visibility["cutsites"] === true && display.showEnzymes,
    cutsitesInSequence: visibility["cutsitesInSequence"] === true && display.showEnzymes,
    orfs: visibility["orfs"] === true || display.showTranslationsAndOrfs,
    dnaColors: display.showColors,
    axisNumbers: display.showLocations,
  };
}

function mergedLabelVisibility(
  labels: Readonly<Record<string, boolean>>,
  options: ViewOptions,
  display: MapDisplayOptions,
): Readonly<Record<string, boolean>> {
  return {
    ...labels,
    features: options.showFeatureLabels && display.showFeatures,
    cutsites: options.showCutsiteLabels && display.showEnzymes,
    primers: display.showPrimers,
  };
}

export function panelGeometry(
  panel: OvePanel,
  options: ViewOptions = DEFAULT_VIEW_OPTIONS,
  display: MapDisplayOptions = DEFAULT_MAP_DISPLAY,
): PanelGeometryConfig {
  const base = CONFIG[panel];
  return {
    ...base,
    annotationVisibility: mergedAnnotationVisibility(base.annotationVisibility, options, display),
    annotationLabelVisibility: mergedLabelVisibility(
      base.annotationLabelVisibility,
      options,
      display,
    ),
  };
}

/** Panel geometry editor props that expose interactive OVE sliders. */
const INTERACTIVE_VIEW_PROPS: ReadonlySet<string> = new Set([
  "withRotateCircularView",
  "withZoomCircularView",
  "withZoomLinearView",
]);

interface ReadOnlyPanelPresentationOptions {
  readonly panel: OvePanel;
  readonly name?: string | undefined;
  readonly viewOptions?: ViewOptions | undefined;
  readonly display?: MapDisplayOptions | undefined;
  /** Interactive mounts keep OVE's own rotate/zoom sliders; passive ones omit them. */
  readonly interactive?: boolean | undefined;
  readonly annotationVisibility?: Readonly<Record<string, boolean>> | undefined;
  readonly annotationLabelVisibility?: Readonly<Record<string, boolean>> | undefined;
  readonly fullOuterAnnotationLabels?: boolean | undefined;
  /**
   * An explicit enzyme selection. Supplied with an empty list, no cut-site
   * layer or label draws, matching the main surface's empty-selection rule.
   * Absent leaves the panel profile untouched (no enzyme sites are searched).
   */
  readonly mapEnzymes?: readonly string[] | undefined;
}

export interface ReadOnlyPanelPresentation {
  readonly annotationVisibility: Readonly<Record<string, boolean>>;
  readonly annotationLabelVisibility: Readonly<Record<string, boolean>>;
  /** The geometry editor props the store seed applies. */
  readonly editorProps: Readonly<Record<string, unknown>>;
  /** The props the non-redux read-only view receives (geometry + typography). */
  readonly viewProps: Readonly<Record<string, unknown>>;
}

function withEnzymeVisibility(
  visibility: Readonly<Record<string, boolean>>,
  provided: boolean,
  visible: boolean,
): Readonly<Record<string, boolean>> {
  if (!provided) return visibility;
  return {
    ...visibility,
    cutsites: visible && visibility["cutsites"] === true,
    cutsitesInSequence: visible && visibility["cutsitesInSequence"] === true,
  };
}

function withEnzymeLabels(
  labels: Readonly<Record<string, boolean>>,
  provided: boolean,
  visible: boolean,
): Readonly<Record<string, boolean>> {
  if (!provided) return labels;
  return {
    ...labels,
    cutsites: visible && labels["cutsites"] === true,
  };
}

function readOnlyViewProps(
  geometry: PanelGeometryConfig,
  options: ReadOnlyPanelPresentationOptions,
  interactive: boolean,
): Record<string, unknown> {
  const viewProps: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(geometry.editorProps)) {
    // Reason: full outer labels stay an explicit opt-in on the read-only view;
    // omitting the key keeps its historical inside-label default for every
    // other consumer.
    if (key === "showCicularViewInternalLabels") continue;
    if (!interactive && INTERACTIVE_VIEW_PROPS.has(key)) continue;
    viewProps[key] = value;
  }
  if (options.panel === "circular" && options.fullOuterAnnotationLabels === true) {
    const internal = geometry.editorProps["showCicularViewInternalLabels"];
    if (typeof internal === "boolean") viewProps["showCicularViewInternalLabels"] = internal;
  }
  Object.assign(
    viewProps,
    geometry.panelProps,
    mapPresentationTypography(options.panel, options.name ?? ""),
  );
  return viewProps;
}

/**
 * Resolve the one read-only panel presentation from the adapter's geometry
 * profile. Interactive mounts receive OVE's own rotate/zoom props; passive
 * mounts keep the typography and label profile without making a static preview
 * interactive. The read-only view keeps its historical compact map typography
 * and opt-in outer labels; enzyme cut-site layers are only enabled when an
 * explicit non-empty selection is supplied, so an empty selection draws none.
 */
export function readOnlyPanelPresentation(
  options: ReadOnlyPanelPresentationOptions,
): ReadOnlyPanelPresentation {
  const geometry = panelGeometry(
    options.panel,
    options.viewOptions ?? DEFAULT_VIEW_OPTIONS,
    options.display ?? DEFAULT_MAP_DISPLAY,
  );
  const enzymesProvided = options.mapEnzymes !== undefined;
  const enzymesVisible = enzymesProvided && (options.mapEnzymes?.length ?? 0) > 0;
  const annotationVisibility = withEnzymeVisibility(
    {
      ...geometry.annotationVisibility,
      ...options.annotationVisibility,
    },
    enzymesProvided,
    enzymesVisible,
  );
  const annotationLabelVisibility = withEnzymeLabels(
    {
      ...geometry.annotationLabelVisibility,
      ...options.annotationLabelVisibility,
    },
    enzymesProvided,
    enzymesVisible,
  );
  return {
    annotationVisibility,
    annotationLabelVisibility,
    editorProps: geometry.editorProps,
    viewProps: readOnlyViewProps(geometry, options, options.interactive !== false),
  };
}

/**
 * The base `annotationVisibility` a panel needs, merged over OVE's own
 * defaults. Exported so tests assert the adapter profile rather than a copy.
 */
export function panelVisibility(
  panel: OvePanel,
  options: ViewOptions = DEFAULT_VIEW_OPTIONS,
  display: MapDisplayOptions = DEFAULT_MAP_DISPLAY,
): Readonly<Record<string, boolean>> {
  return panelGeometry(panel, options, display).annotationVisibility;
}

/**
 * The scroll offset that puts `targetCenter` in the middle of a horizontal
 * viewport, clamped to the scrollable range. Used when a panel switch has to
 * reveal a selection in the fork's one-row LinearView, which does not scroll
 * on its own.
 */
export function centeredScrollLeft(
  targetCenter: number,
  viewportWidth: number,
  scrollWidth: number,
): number {
  const maximum = Math.max(0, scrollWidth - viewportWidth);
  const desired = targetCenter - viewportWidth / 2;
  return Math.max(0, Math.min(maximum, Math.round(desired)));
}

/** Every visibility layer the adapter turns off, for the honesty table. */
export function hiddenLayers(
  panel: OvePanel,
  options: ViewOptions = DEFAULT_VIEW_OPTIONS,
  display: MapDisplayOptions = DEFAULT_MAP_DISPLAY,
): readonly string[] {
  return Object.entries(panelGeometry(panel, options, display).annotationVisibility)
    .filter(([, value]) => value === false)
    .map(([key]) => key)
    .sort();
}
