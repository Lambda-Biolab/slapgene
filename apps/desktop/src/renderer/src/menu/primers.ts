import {
  PRIMERS_REASON,
  REQUIRES_DOCUMENT,
  command,
  primerTargetReason,
  unavailable,
  type MenuCapabilities,
  type MenuDefinition,
} from "./shared";

export function primersMenu(capabilities: MenuCapabilities): MenuDefinition {
  return {
    id: "primers",
    label: "Primers",
    items: [
      command("primer-database", "Primer Database…", "primers:database", true, REQUIRES_DOCUMENT),
      command(
        "add-primer",
        "Add Primer…",
        "primers:add",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
        "Ctrl+R",
      ),
      command(
        "edit-primer",
        "Edit Primer…",
        "primers:edit",
        capabilities.dnaDocumentOpen && capabilities.primerSelected,
        primerTargetReason(capabilities),
      ),
      command(
        "remove-primer",
        "Remove Primer",
        "primers:remove",
        capabilities.dnaDocumentOpen && capabilities.primerSelected,
        primerTargetReason(capabilities),
      ),
      command(
        "primer-color",
        "Primer Color…",
        "primers:color",
        capabilities.dnaDocumentOpen && capabilities.primerSelected,
        primerTargetReason(capabilities),
      ),
      command(
        "hybridization",
        "Hybridization Parameters…",
        "primers:hybridization",
        capabilities.dnaDocumentOpen,
        "Open a DNA document first",
      ),
      unavailable("show-hide-primers", "Show or Hide Primers ▸", PRIMERS_REASON),
      unavailable("import-primers", "Import Primers ▸", PRIMERS_REASON),
      command(
        "export-primers",
        "Export Primer Data…",
        "primers:export",
        capabilities.documentOpen,
        REQUIRES_DOCUMENT,
      ),
      unavailable("primers-preferences", "Primers Preferences", PRIMERS_REASON),
    ],
  };
}
