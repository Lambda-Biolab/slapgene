/**
 * Panel-list reshaping for the adapter's selection-layer update.
 *
 * OVE's `PANELS_SHOWN_UPDATE` replaces the whole panel list, so the adapter used
 * to resend only the panel it owns. That was harmless while the map/sequence
 * surface was the only entry in its group; since G11 the editor can also hold
 * an alignment tab (opened by the fork's own `createNewAlignment`), and a
 * selection change must not close it.
 *
 * The helper is pure so the rule is unit-tested without mounting React.
 */
import type { OveInclusiveRange } from "./coordinates.js";

/** One entry of OVE's `panelsShown` list, read as the view stores it. */
export interface OvePanelEntry {
  readonly id: string;
  readonly active?: boolean;
  readonly [key: string]: unknown;
}

export type OvePanelGroup = readonly OvePanelEntry[];
export type OvePanelGroups = readonly OvePanelGroup[];

/**
 * Attach selection layers to the panel this mount owns, keeping every other
 * panel entry (and its active flag) exactly as OVE holds it.
 *
 * Returns null when the panel is not in the list, which tells the caller to
 * rebuild the mount-style single-entry group instead.
 */
export function preservePanelsWithSelectionLayers(
  groups: OvePanelGroups,
  panelId: string,
  layers: readonly OveInclusiveRange[],
): OvePanelEntry[][] | null {
  let matched = false;
  const next = groups.map((group) =>
    group.map((entry) => {
      if (entry.id !== panelId) return entry;
      matched = true;
      return { ...entry, additionalSelectionLayers: layers };
    }),
  );
  return matched ? next : null;
}

/**
 * Replace one panel entry, keeping every other tab and the replaced entry's
 * active/full-screen state. Switching between OVE's circular and linear panels
 * changes only the map tab; an alignment tab opened by `showAlignment` must
 * stay open (and stay active when it was active).
 *
 * Returns null when the panel is not in the list, so the caller can fall back
 * to the mount-style single-entry group.
 */
export function replacePanelPreservingOthers(
  groups: OvePanelGroups,
  panelId: string,
  nextEntry: OvePanelEntry,
): OvePanelEntry[][] | null {
  let matched = false;
  const next = groups.map((group) =>
    group.map((entry) => {
      if (entry.id !== panelId) return entry;
      matched = true;
      // exactOptionalPropertyTypes: only overwrite `active` when the existing
      // entry actually declares it.
      return {
        ...entry,
        ...nextEntry,
        ...(entry.active === undefined ? {} : { active: entry.active }),
      };
    }),
  );
  return matched ? next : null;
}
