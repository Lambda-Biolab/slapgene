import type { EnzymeSetMenuItem } from "../enzyme-set-model";
import {
  ENZYME_DATABASE_REASON,
  ENZYMES_PREFERENCES_REASON,
  command,
  submenu,
  unavailable,
  type MenuCapabilities,
  type MenuDefinition,
} from "./shared";

/**
 * The Enzymes menu.
 *
 * `enzymeSets` is the model's Use Enzyme Set source: bundled sets first, then
 * saved sets, each with its count and whether the session selection matches it.
 * The shell passes it in, so the menu never reads settings or the catalog on
 * its own.
 */
export function enzymesMenu(
  capabilities: MenuCapabilities,
  enzymeSets: readonly EnzymeSetMenuItem[] = [],
): MenuDefinition {
  return {
    id: "enzymes",
    label: "Enzymes",
    items: [
      // The picker reads the session's curated catalog; it needs no document.
      command("choose-enzymes", "Choose Enzymes…", "enzymes:choose", true, "", "Ctrl+E"),
      submenu(
        "enzyme-set",
        "Use Enzyme Set",
        enzymeSets.map((set) =>
          command(
            `use-set-${set.id}`,
            `${set.name} (${String(set.count)})${set.checked ? " · current" : ""}`,
            set.actionId,
            true,
            "",
          ),
        ),
      ),
      command("manage-sets", "Manage Enzyme Sets…", "enzymes:manage-sets", true, ""),
      command("save-enzyme-set", "Save Enzyme Set…", "enzymes:save-set", true, ""),
      command(
        "export-enzyme-set",
        "Export Enzyme Set…",
        "enzymes:export-set",
        capabilities.enzymeSelection,
        "Select at least one enzyme first",
      ),
      // Methylation flags live on one DNA document, so the editor needs one.
      command(
        "edit-methylation",
        "Edit Methylation…",
        "enzymes:methylation",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      // The Enzymes view's per-row eye control is the implemented Show/Hide
      // surface; this command only restores every selected enzyme's map label.
      command(
        "show-all-enzymes",
        "Show All Enzymes",
        "enzymes:show-all",
        capabilities.enzymeHidden,
        "Every selected enzyme is already visible",
      ),
      unavailable("custom-enzymes", "Add Custom Enzyme…", ENZYME_DATABASE_REASON),
      command(
        "restriction-enzymes",
        "Restriction Enzymes",
        "view:enzymes",
        true,
        "",
        "Ctrl+Shift+E",
      ),
      command(
        "view-noncutters",
        "View Noncutters",
        "enzymes:noncutters",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      command(
        "highlight-enzyme-site",
        "Highlight Selected Enzyme Site",
        "enzymes:highlight-site",
        capabilities.enzymeSiteSelected,
        "Select an enzyme site first",
      ),
      command(
        "clear-enzyme-site-highlight",
        "Clear Highlighting for Selected Enzyme Site",
        "enzymes:clear-site-highlight",
        capabilities.enzymeSiteSelected,
        "Select an enzyme site first",
      ),
      command(
        "clear-all-enzyme-site-highlights",
        "Clear Highlighting for All Enzyme Sites",
        "enzymes:clear-all-site-highlights",
        capabilities.enzymeSiteHighlighted,
        "Highlight an enzyme site first",
      ),
      unavailable("enzyme-database", "Enzyme Database", ENZYME_DATABASE_REASON),
      unavailable("enzymes-preferences", "Enzymes Preferences", ENZYMES_PREFERENCES_REASON),
    ],
  };
}
