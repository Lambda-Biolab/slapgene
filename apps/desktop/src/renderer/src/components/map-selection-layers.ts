/**
 * Shared map/sequence selection-channel layers for the static previews and the
 * selectable workspace.
 *
 * Both components draw caller-supplied highlight groups and markers through
 * OVE's selection channel; neither draws a second molecular renderer. This
 * module owns the one conversion from the presentation shapes to the adapter's
 * layers, including the marker activation token scope, so the preview and the
 * interactive workspace can never disagree about a marker's identity.
 */
import {
  activateMarkerLayers,
  inclusiveRangesForSpans,
  type OveInclusiveRange,
} from "@slapgene/ove-adapter";
import { tokenValue } from "@slapgene/ui";

/**
 * Resolve a token as a theme-following CSS value with its light value as the
 * fallback. The OVE renderer spreads a layer's `style` onto its rendered path
 * or row block, so both themes resolve the token the document/theme actually
 * has instead of freezing the light value here.
 */
function themedToken(token: string): string {
  return `var(${token}, ${tokenValue(token)})`;
}

/** Non-text map indicators need >=3:1 on the canvas; 0.8 clears it in both themes. */
const HIGHLIGHT_LAYER_OPACITY = 0.8;

/** One source span a host wants drawn in the selection channel. Half-open. */
export interface StaticMapHighlightSpan {
  readonly start: number;
  readonly end: number;
}

/** One styled pass of highlights: the spans and the design token colour. */
export interface StaticMapHighlightGroup {
  readonly spans: readonly StaticMapHighlightSpan[];
  /** A design token name, e.g. `--og-color-danger`. */
  readonly token: string;
  /** Class placed on the rendered layers, e.g. `cloning-preview--replace`. */
  readonly className: string;
  readonly style?: Readonly<Record<string, string | number>>;
}

/** One caret-like mark at a single residue, optionally with a stable id. */
export interface StaticMapMarker {
  /** 0-based residue; a marker outside the molecule is not drawn. */
  readonly position: number;
  /** A design token name, e.g. `--og-color-warning-text`. */
  readonly token: string;
  readonly className: string;
  readonly style?: Readonly<Record<string, string | number>>;
  /** Stable identity the host publishes for marker selection, e.g. a junction id. */
  readonly id?: string;
  /**
   * Short visible callout label (for example `J1`), when the host wants the
   * marker's identity readable on the map itself. Absent keeps the marker an
   * unlabelled point drawing.
   */
  readonly label?: string | undefined;
  /**
   * Selected/current identity: its callout gets the first claim on the
   * collision-free slot before ordinary markers are placed around it.
   */
  readonly priority?: boolean | undefined;
  /** Deterministic placement rank; lower claims a slot first. */
  readonly priorityRank?: number | undefined;
  /** The presentation category, used for callout styling and evidence. */
  readonly kind?: "junction" | "site" | "annotation" | undefined;
  /** Selected/current state carried to the callout badge. */
  readonly selected?: boolean | undefined;
}

/** Why a restriction site claims map-label priority. */
type StaticMapSitePriority =
  | "preparation"
  | "selected-annotation"
  | "selected-enzyme"
  | "incidental";

/**
 * One real restriction site resolved by the host's science/payload path.
 *
 * `key` is a stable occurrence identity; repeated enzyme names are legal and
 * distinguished by their coordinate. `position` is the 0-based cut/site shown
 * on the map and `coordinate` is the 1-based display number.
 */
export interface StaticMapSite {
  readonly key: string;
  readonly enzyme: string;
  readonly position: number;
  readonly coordinate?: number | undefined;
  readonly label?: string | undefined;
  readonly priority?: StaticMapSitePriority | undefined;
  readonly selected?: boolean | undefined;
}

/** The 1-based display coordinate of a site. */
function siteCoordinate(site: StaticMapSite): number {
  return site.coordinate ?? site.position + 1;
}

/** A unique, readable map label for one site occurrence (never only its name). */
export function siteCalloutLabel(site: StaticMapSite): string {
  return site.label ?? `${site.enzyme} · ${siteCoordinate(site)}`;
}

/** True when a site set is dense enough that OVE's label relaxer collides. */
export function isDenseSiteSet(sites: readonly StaticMapSite[]): boolean {
  if (sites.length > 6) return true;
  const seen = new Set<string>();
  for (const site of sites) {
    if (seen.has(site.enzyme)) return true;
    seen.add(site.enzyme);
  }
  return false;
}

/** Deterministic site priority: preparation, junction/annotation, selected enzyme, incidental. */
export function sitePriorityRank(site: StaticMapSite, selectedKeys: ReadonlySet<string>): number {
  if (site.priority === "preparation") return 0;
  if (site.priority === "selected-annotation" || site.selected === true) return 1;
  if (site.priority === "selected-enzyme" || selectedKeys.has(site.key)) return 2;
  return 3;
}

/**
 * Site markers for the selected/preparation occurrences that need visible map
 * emphasis. Incidental sites stay discovery rows in the legend instead of
 * flooding the map with carets; the adapter cut-site tick stays untouched.
 */
export function cutSiteMarkers(
  sites: readonly StaticMapSite[] | undefined,
  selectedKeys: readonly string[] | undefined = [],
  length: number,
): readonly StaticMapMarker[] {
  const selected = new Set(selectedKeys ?? []);
  return (sites ?? []).flatMap((site, index) => {
    const rank = sitePriorityRank(site, selected);
    if (rank > 2 || site.position < 0 || site.position >= length) return [];
    const isSelected = site.selected === true || selected.has(site.key);
    return [
      {
        position: site.position,
        token: "--og-color-warning-text",
        className: `og-map-site-marker og-map-site-marker--${String(index)} cloning-preview--cut ${
          rank === 0 ? "cloning-preview--cut-preparation" : "cloning-preview--cut-selected"
        }`,
        id: `site:${site.key}`,
        label: siteCalloutLabel(site),
        priority: true,
        priorityRank: rank,
        kind: "site" as const,
        // Preparation cuts are preparation state (rank 0), not a selected
        // enzyme site, so their callout must not also claim selection.
        selected: rank === 0 ? false : isSelected,
      },
    ];
  });
}

/** The inclusive ranges a set of highlight groups draws on a molecule. */
export function highlightRangesForGroups(
  groups: readonly StaticMapHighlightGroup[] | undefined,
  length: number,
): readonly OveInclusiveRange[] {
  return (groups ?? []).flatMap((group) => inclusiveRangesForSpans(group.spans, length));
}

/**
 * The adapter selection-channel layers for styled highlight groups, in source
 * order. Each layer carries its group's design token colour and class.
 */
export function selectionLayersForHighlightGroups(
  groups: readonly StaticMapHighlightGroup[] | undefined,
  length: number,
): readonly unknown[] {
  return (groups ?? []).flatMap((group) => {
    const color = themedToken(group.token);
    return inclusiveRangesForSpans(group.spans, length).map((range) => ({
      ...range,
      color,
      className: group.className,
      hideCarets: true,
      hideTitle: true,
      style: {
        opacity: HIGHLIGHT_LAYER_OPACITY,
        fill: color,
        stroke: color,
        strokeWidth: 1,
        ...(group.style ?? {}),
      },
    }));
  });
}

/**
 * The adapter selection-channel layers for point markers plus the token lookup
 * that maps a clicked marker back to its stable identity.
 *
 * Only a marker with an identity on a render that supplies an open action is
 * activated by `activateMarkerLayers`; every other marker stays a pure drawing.
 * The scope covers the mounted surface and the optional selection scope so a
 * token from an earlier candidate can never match a later one.
 */
export function selectionLayersForMarkers(
  markers: readonly StaticMapMarker[] | undefined,
  length: number,
  options: {
    readonly onMarkerSelect?: ((id: string) => void) | undefined;
    readonly scope: string;
  },
): {
  readonly layers: readonly unknown[];
  readonly lookup: ReadonlyMap<string, string>;
} {
  const points = (markers ?? []).flatMap((marker) =>
    marker.position >= 0 && marker.position < length
      ? [
          {
            id: options.onMarkerSelect === undefined ? undefined : marker.id,
            layer: {
              start: marker.position,
              end: marker.position,
              color: themedToken(marker.token),
              // The shared overlay class lets the callout overlay measure
              // every marker layer from one stable selector while the token
              // class keeps pointer activation scoped to identified markers.
              className: `og-map-overlay-marker ${marker.className}`,
              // `false`, not `true`: the fork's two selection carets are the
              // point mark on both views.
              hideCarets: false,
              hideTitle: true,
              ...(marker.style === undefined ? {} : { style: marker.style }),
            },
          },
        ]
      : [],
  );
  return activateMarkerLayers(points, options.scope);
}

/** True once a mounted marker render can actually report a gesture. */
export function markerInteractionEnabled(
  onMarkerSelect: ((id: string) => void) | undefined,
  lookup: ReadonlyMap<string, string>,
): boolean {
  return onMarkerSelect !== undefined && lookup.size > 0;
}

/** Valid marker positions for published `data-*` facts. */
export function validMarkerPositions(
  markers: readonly StaticMapMarker[] | undefined,
  length: number,
): readonly number[] {
  return (markers ?? [])
    .filter((marker) => marker.position >= 0 && marker.position < length)
    .map((marker) => marker.position);
}
