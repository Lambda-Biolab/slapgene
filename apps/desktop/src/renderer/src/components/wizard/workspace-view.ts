/**
 * Pure workspace view helpers shared by the SelectableWorkspace renderer.
 *
 * They stay separate from the React component so the workspace's layer
 * visibility, Display menu entries and enzyme-name derivation can be unit
 * tested without mounting the pinned OVE surface.
 */
import {
  DEFAULT_VIEW_OPTIONS,
  panelGeometry,
  type MapDisplayKey,
  type MapDisplayOptions,
} from "@slapgene/ove-adapter";
import type { Span } from "@slapgene/core";
import type { WorkspaceRow, WorkspaceView } from "../../assembly-workspace-model";
import { displayMenuEntries, type DisplayMenuEntry } from "../PlasmidViewControls";
import { isDenseSiteSet, type StaticMapSite } from "../map-selection-layers";

/**
 * The enzyme names the caller's published site rows represent. Site rows are
 * already computed by the dialog's science path; drawing them never searches or
 * edits a document. The label's first token is the enzyme name (`SmaI (691)` or
 * `SmaI`); the row key prefix is the fallback.
 */
export function workspaceEnzymeNames(sites: readonly WorkspaceRow[]): readonly string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const site of sites) {
    const labelToken = site.label.trim().split(/\s+/u)[0] ?? "";
    const keyToken = site.key.split(":")[0]?.trim() ?? "";
    const name = labelToken.length > 0 ? labelToken : keyToken;
    if (name.length === 0 || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

/** The honest reason a workspace has no enzyme layer to draw. */
export function workspaceEnzymeReason(
  sites: readonly WorkspaceRow[],
  sitesReason: string | null,
): string | null {
  if (sites.length > 0) return null;
  return sitesReason ?? "No enzyme sites are published for this document.";
}

/**
 * Convert the caller's published enzyme rows into map site occurrences.
 * The row key stays the stable occurrence identity; repeated enzyme names are
 * distinguished by the 1-based coordinate derived from the published span.
 */
export function workspaceMapSites(
  sites: readonly WorkspaceRow[],
  preparationKeys: readonly string[] = [],
): readonly StaticMapSite[] {
  const prepared = new Set(preparationKeys);
  const fallback = [...sites];
  return fallback.map((site) => {
    const enzyme = workspaceEnzymeNames([site])[0] ?? site.key;
    const position = Math.max(0, site.span.start);
    const coordinate = position + 1;
    return {
      key: site.key,
      enzyme,
      position,
      coordinate,
      label: `${enzyme} · ${String(coordinate)}`,
      ...(prepared.has(site.key) ? { priority: "preparation" as const, selected: false } : {}),
    };
  });
}

/**
 * The explicitly selected site occurrences: caller-provided preparation cut
 * ids plus any row matching the workspace's single range/caret selection.
 */
export function workspaceSelectedSiteKeys(
  sites: readonly WorkspaceRow[],
  selection: Span | null,
  explicitKeys: readonly string[] = [],
): readonly string[] {
  const keys = new Set(explicitKeys);
  if (selection !== null) {
    for (const row of sites) {
      const start = Math.max(0, row.span.start);
      const end = Math.max(start + 1, row.span.end);
      if (selection.kind === "caret") {
        if (selection.start === start || selection.start === end - 1) keys.add(row.key);
      } else if (selection.start === start && selection.end === end && end - start <= 1) {
        keys.add(row.key);
      }
    }
  }
  return [...keys];
}

/** True when the workspace's site rows need the disclosed dense legend. */
export function workspaceHasDenseSites(sites: readonly WorkspaceRow[]): boolean {
  return isDenseSiteSet(workspaceMapSites(sites));
}

/**
 * Visibility for the independently checked workspace layers.
 *
 * The base profile is the adapter's own panel geometry; the workspace adds its
 * own two facts: the sequence row draws the projected core translations lane
 * (never an ORF search), and enzyme cut-site layers exist only when the
 * caller-supplied site rows supply at least one enzyme. An empty selection
 * therefore draws no cut sites instead of falling back to every enzyme.
 */
export function workspaceDisplayVisibility(
  view: "map" | "sequence",
  display: MapDisplayOptions,
  options: { readonly hasEnzymes?: boolean } = {},
): Readonly<Record<string, boolean>> {
  const panel = view === "sequence" ? "sequence" : "circular";
  const geometry = panelGeometry(panel, DEFAULT_VIEW_OPTIONS, display);
  const hasEnzymes = options.hasEnzymes ?? true;
  return {
    ...geometry.annotationVisibility,
    // The workspace has no ORF search; the Display check drives the real core
    // translation lane on the sequence row only.
    orfs: false,
    translations: view === "sequence" ? display.showTranslationsAndOrfs : false,
    cutsites: hasEnzymes && geometry.annotationVisibility["cutsites"] === true,
    cutsitesInSequence: hasEnzymes && geometry.annotationVisibility["cutsitesInSequence"] === true,
  };
}

/**
 * The Display menu for the workspace: every shared item stays in the reviewed
 * order. Layers the host cannot honour carry a named reason instead of being
 * silently absent or inert: enzymes need supplied site rows, and translation
 * lanes belong to the Sequence view.
 */
export function workspaceDisplayEntries(
  display: MapDisplayOptions,
  view: WorkspaceView,
  options: { readonly hasEnzymes?: boolean; readonly enzymesReason?: string | null } = {},
): readonly DisplayMenuEntry[] {
  const unsupported: Partial<Record<MapDisplayKey, string>> = {};
  if (options.hasEnzymes !== true) {
    unsupported.enzymes =
      options.enzymesReason ?? "No enzyme sites are published for this document.";
  }
  if (view !== "sequence") {
    unsupported.translationsAndOrfs =
      "Translation lanes belong to the Sequence view; the workspace map draws no ORF arcs.";
  }
  return displayMenuEntries(display, unsupported);
}
