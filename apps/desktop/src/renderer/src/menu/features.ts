import {
  FEATURES_REASON,
  REQUIRES_DOCUMENT,
  command,
  featureTargetReason,
  translationTargetReason,
  unavailable,
  type MenuCapabilities,
  type MenuDefinition,
} from "./shared";

/**
 * Feature commands.
 *
 * Add takes its location from the current range selection, so it is enabled by
 * an open document and refuses in the dialog when the selection is empty, a
 * caret or several ranges. Edit, Remove and Color act on the Features table
 * row selection and say which table row is missing instead of only greying out.
 */
export function featuresMenu(capabilities: MenuCapabilities): MenuDefinition {
  return {
    id: "features",
    label: "Features",
    items: [
      command(
        "add-feature",
        "Add Feature…",
        "features:add",
        capabilities.documentOpen,
        REQUIRES_DOCUMENT,
        "Ctrl+T",
      ),
      command(
        "edit-feature",
        "Edit Feature…",
        "features:edit",
        capabilities.documentOpen && capabilities.featureSelected,
        featureTargetReason(capabilities),
      ),
      command(
        "duplicate-feature",
        "Duplicate Feature…",
        "features:duplicate",
        capabilities.documentOpen && capabilities.featureSelected,
        featureTargetReason(capabilities),
        "Ctrl+Shift+T",
      ),
      command(
        "remove-feature",
        "Remove Feature",
        "features:remove",
        capabilities.documentOpen && capabilities.featureSelected,
        featureTargetReason(capabilities),
      ),
      command(
        "feature-color",
        "Feature Color…",
        "features:color",
        capabilities.documentOpen && capabilities.featureSelected,
        featureTargetReason(capabilities),
      ),
      command(
        "add-translation",
        "Add Translation…",
        "features:add-translation",
        capabilities.documentOpen,
        REQUIRES_DOCUMENT,
      ),
      command(
        "edit-translation",
        "Edit Translation…",
        "features:edit-translation",
        capabilities.documentOpen && capabilities.translationSelected,
        translationTargetReason(capabilities),
      ),
      command(
        "remove-translation",
        "Remove Translation",
        "features:remove-translation",
        capabilities.documentOpen && capabilities.translationSelected,
        translationTargetReason(capabilities),
      ),
      unavailable("show-hide-features", "Show or Hide Features ▸", FEATURES_REASON),
      command(
        "import-features",
        "Import Features…",
        "features:import",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      command(
        "export-features",
        "Export Feature Data…",
        "features:export",
        capabilities.documentOpen,
        REQUIRES_DOCUMENT,
      ),
      unavailable("detect-features", "Detect Common Features…", FEATURES_REASON),
      unavailable("add-feature-type", "Add Feature Type…", FEATURES_REASON),
      unavailable("manage-feature-types", "Manage Feature Types…", FEATURES_REASON),
    ],
  };
}
