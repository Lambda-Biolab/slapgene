/**
 * The enzyme selection, stated once where the Enzymes view can read it.
 *
 * The map's cutsite layer, the Enzymes view's site rows and the digest all draw
 * from the session's one selection over the full 612-record
 * `@slapgene/science` catalog. This module owns the sentence that says so,
 * including the default, its session scope and the named-set persistence, so the
 * statement has one place to update when the catalog or the settings shape
 * changes.
 */
import {
  DEFAULT_ENZYME_SELECTION,
  DEFAULT_ENZYME_SET_NAME,
  ENZYME_CATALOG_SIZE,
} from "./enzyme-model";

/**
 * The one place the single selection and its default are stated: what is
 * labelled on the map is exactly what the Enzymes view and the digest can cut
 * with, and a fresh session starts from the built-in "Common cutters" set.
 */
export const ENZYME_CATALOG_CAVEAT =
  `The map's cut labels, this site table and the digest all use the same selection ` +
  `from the ${String(ENZYME_CATALOG_SIZE)}-record @slapgene/science catalog. The map ` +
  `draws only the names its pinned OVE enzyme list knows; this table and the digest ` +
  `name every selected enzyme. A new session starts with the built-in ` +
  `"${DEFAULT_ENZYME_SET_NAME}" set, the ${String(DEFAULT_ENZYME_SELECTION.length)} ` +
  "curated six-base cutters; clearing the selection draws no map label and cuts no " +
  "fragment. The selection is session state: it resets when the app restarts, while " +
  "named sets saved in the picker persist in settings.";
