import {
  REQUIRES_DOCUMENT,
  command,
  unavailable,
  type MenuCapabilities,
  type MenuDefinition,
} from "./shared";

function dnaSelectionReason(capabilities: MenuCapabilities): string {
  if (!capabilities.documentOpen) return REQUIRES_DOCUMENT;
  return capabilities.proteinDocumentOpen
    ? "Export Selected DNA is not available for a protein document"
    : "Select a range in the DNA document first";
}

function proteinSelectionReason(capabilities: MenuCapabilities): string {
  if (!capabilities.documentOpen) return REQUIRES_DOCUMENT;
  return !capabilities.proteinDocumentOpen
    ? "Export Selected Protein is not available for a DNA or RNA document"
    : "Select a range in the protein document first";
}

/** Both selection exports need an open document, a selection and save rights. */
function canExportSelection(capabilities: MenuCapabilities): boolean {
  return capabilities.documentOpen && capabilities.canSaveAs && capabilities.hasSelection;
}

export function fileMenu(capabilities: MenuCapabilities): MenuDefinition {
  return {
    id: "file",
    label: "File",
    items: [
      command("new-dna", "New DNA or RNA File…", "file:new-dna", true, REQUIRES_DOCUMENT, "Ctrl+N"),
      unavailable(
        "new-protein",
        "New Protein File…",
        "New protein documents are not part of the document factory; only DNA and RNA can be created",
        "Ctrl+Alt+N",
      ),
      command(
        "new-from-selection",
        "New File from Selection…",
        "file:new-from-selection",
        capabilities.documentOpen && capabilities.hasSelection,
        capabilities.documentOpen ? "Select a range in the Sequence view first" : REQUIRES_DOCUMENT,
        "Ctrl+Shift+N",
      ),
      command("open-files", "Open Files…", "file:open", true, REQUIRES_DOCUMENT, "Ctrl+O"),
      command("import", "Import ▸", "file:import", true, REQUIRES_DOCUMENT),
      unavailable(
        "open-recent",
        "Open Recent File ▸",
        "Recent files are listed in the project rail",
      ),
      command(
        "close-tab",
        "Close Tab",
        "file:close",
        capabilities.canClose,
        REQUIRES_DOCUMENT,
        "Ctrl+W",
      ),
      command(
        "close-all-tabs",
        "Close All Tabs",
        "file:close-all",
        capabilities.canClose,
        REQUIRES_DOCUMENT,
        "Ctrl+Shift+W",
      ),
      unavailable(
        "close-all-windows",
        "Close All Windows",
        "The window close path is owned by the operating system",
      ),
      command(
        "save",
        "Save",
        "file:save",
        capabilities.canSave,
        capabilities.documentOpen ? "No unsaved changes" : REQUIRES_DOCUMENT,
        "Ctrl+S",
      ),
      command(
        "save-as",
        "Save As…",
        "file:save-as",
        capabilities.canSaveAs,
        REQUIRES_DOCUMENT,
        "Ctrl+Shift+S",
      ),
      command(
        "save-all",
        "Save All",
        "file:save-all",
        capabilities.canSaveAll,
        "No documents have unsaved changes",
        "Ctrl+Alt+S",
      ),
      command("export", "Export ▸", "file:export", capabilities.canSaveAs, REQUIRES_DOCUMENT),
      command(
        "export-selected-dna",
        "Export ▸ Selected DNA…",
        "file:export-selected-dna",
        canExportSelection(capabilities) && !capabilities.proteinDocumentOpen,
        dnaSelectionReason(capabilities),
      ),
      command(
        "export-selected-protein",
        "Export ▸ Selected Protein…",
        "file:export-selected-protein",
        canExportSelection(capabilities) && capabilities.proteinDocumentOpen,
        proteinSelectionReason(capabilities),
      ),
      command(
        "export-history",
        "Export History…",
        "file:export-history",
        capabilities.documentOpen,
        REQUIRES_DOCUMENT,
      ),
      command(
        "batch-convert",
        "Batch Convert File Format…",
        "file:batch-convert",
        true,
        REQUIRES_DOCUMENT,
      ),
      unavailable(
        "page-setup",
        "Page Setup…",
        "Printing arrives with a later desktop slice",
        "Ctrl+Shift+P",
      ),
      unavailable("print", "Print…", "Printing arrives with a later desktop slice", "Ctrl+P"),
      unavailable(
        "exit",
        "Exit",
        "The window close path is owned by the operating system",
        "Ctrl+Q",
      ),
    ],
  };
}
