export const VIEW_IDS = ["map", "sequence", "enzymes", "features", "primers", "history"] as const;

export type ViewId = (typeof VIEW_IDS)[number];

export interface ViewDefinition {
  readonly id: ViewId;
  readonly label: string;
  readonly heading: string;
  readonly summary: string;
  readonly nextSlice: string;
}

export const VIEWS: readonly ViewDefinition[] = [
  {
    id: "map",
    label: "Map",
    heading: "Map view",
    summary:
      "The circular map of the active document renders from the pinned OVE fork through the core authority.",
    nextSlice: "Enzyme sites and feature editing arrive with R4c and R5b.",
  },
  {
    id: "sequence",
    label: "Sequence",
    heading: "Sequence view",
    summary:
      "The sequence row renders from the same authority. Residues can be selected, inserted and deleted, and every edit advances one core revision.",
    nextSlice: "Feature and primer tables arrive with R4c and R5b.",
  },
  {
    id: "enzymes",
    label: "Enzymes",
    heading: "Enzymes view",
    summary:
      "Recognition sites for the session's selected enzymes, cut positions and site counts from the curated @slapgene/science catalog.",
    nextSlice:
      "Enzyme sets, the enzyme database and map site display remain later slices; the catalog is not the map's broader enzyme set.",
  },
  {
    id: "features",
    label: "Features",
    heading: "Features view",
    summary:
      "Sortable feature rows from the core document with real joins, wraps, strands, qualifiers and colours.",
    nextSlice: "Feature creation and location editing arrive with R5b.",
  },
  {
    id: "primers",
    label: "Primers",
    heading: "Primers view",
    summary:
      "Sortable primer rows with recorded binding sites, date and notes from the core document.",
    nextSlice: "Primer design, import and management arrive with R5b.",
  },
  {
    id: "history",
    label: "History",
    heading: "History view",
    summary: "The core History graph for the active document lists every recorded transaction.",
    nextSlice: "A branch graph view arrives with later History work.",
  },
];

export interface ShellState {
  readonly activeView: ViewId;
  readonly infoOpen: boolean;
  readonly railOpen: boolean;
}

export const INITIAL_SHELL_STATE: ShellState = Object.freeze({
  activeView: "map",
  infoOpen: true,
  railOpen: true,
});

export function activateView(state: ShellState, view: ViewId): ShellState {
  if (state.activeView === view) return state;
  return { ...state, activeView: view };
}

export function toggleInfo(state: ShellState): ShellState {
  return { ...state, infoOpen: !state.infoOpen };
}

export function toggleRail(state: ShellState): ShellState {
  return { ...state, railOpen: !state.railOpen };
}

export function panelForView(view: ViewId): "map" | "sequence" | null {
  if (view === "map") return "map";
  if (view === "sequence") return "sequence";
  return null;
}

const SHORTCUT_TO_VIEW: Readonly<Record<string, ViewId>> = Object.freeze({
  "1": "map",
  "2": "sequence",
  "3": "enzymes",
  "4": "features",
  "5": "primers",
  "6": "history",
});

/**
 * Ctrl+1..6 (Cmd+1..6 on macOS) select a view, matching the reference surface.
 * Alt combinations are left to the platform.
 */
export function viewForShortcut(
  key: string,
  ctrlKey: boolean,
  metaKey: boolean,
  altKey: boolean,
  shiftKey = false,
): ViewId | null {
  if (altKey || shiftKey) return null;
  if (!ctrlKey && !metaKey) return null;
  return SHORTCUT_TO_VIEW[key] ?? null;
}

export function isInfoShortcut(
  key: string,
  ctrlKey: boolean,
  metaKey: boolean,
  altKey: boolean,
  shiftKey = false,
): boolean {
  if (altKey) return false;
  if (!ctrlKey && !metaKey) return false;
  // The quote glyph is Shift+' on common layouts, so its key name already
  // carries the layout-specific Shift state instead of requiring one.
  if (key === '"') return true;
  return !shiftKey && key === "`";
}

/**
 * Ctrl+Alt+Left (Cmd+Alt+Left on macOS) is View > Flip / Reverse Complement,
 * the whole-document flip. The menu advertises the shortcut, so the shell
 * consumes it and routes to `DocumentStore.reverseComplement`; the store
 * refuses a non-DNA document by name rather than flipping silently.
 */
export function isFlipShortcut(
  key: string,
  ctrlKey: boolean,
  metaKey: boolean,
  altKey: boolean,
  shiftKey = false,
): boolean {
  return !shiftKey && altKey && (ctrlKey || metaKey) && key === "ArrowLeft";
}

/**
 * Ctrl+Alt+I (Cmd+Alt+I on macOS) is Actions > Insert Fragment, the shortcut
 * the menu advertises. It opens the cloning wizard in insert mode; the DNA gate
 * is checked by the caller because the menu capability is the same one.
 */
export function isInsertFragmentShortcut(
  key: string,
  ctrlKey: boolean,
  metaKey: boolean,
  altKey: boolean,
  shiftKey = false,
): boolean {
  return !shiftKey && altKey && (ctrlKey || metaKey) && key.toLowerCase() === "i";
}
