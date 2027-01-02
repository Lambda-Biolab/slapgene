import type { ThemePreference } from "../../../shared/ipc";
import {
  REQUIRES_DOCUMENT,
  command,
  submenu,
  unavailable,
  viewItem,
  type MenuCapabilities,
  type MenuDefinition,
} from "./shared";

const REQUIRES_DNA = "Open a DNA document first";

/**
 * The three stored preferences, in the order the Preferences dialog lists them.
 * The label of the stored one carries the same marker the Use Enzyme Set submenu
 * uses for the set a project already applies.
 */
const APPEARANCE_OPTIONS: ReadonlyArray<readonly [ThemePreference, string]> = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

export function viewMenu(
  capabilities: MenuCapabilities,
  appearance: ThemePreference,
): MenuDefinition {
  return {
    id: "view",
    label: "View",
    items: [
      viewItem("map", "Map", "Ctrl+1"),
      viewItem("sequence", "Sequence", "Ctrl+2"),
      viewItem("enzymes", "Enzymes", "Ctrl+3"),
      viewItem("features", "Features", "Ctrl+4"),
      viewItem("primers", "Primers", "Ctrl+5"),
      viewItem("history", "History", "Ctrl+6"),
      command(
        "split-window",
        "Split Window",
        "layout:split-side-by-side",
        capabilities.documentOpen,
        REQUIRES_DOCUMENT,
        "Ctrl+/",
      ),
      command(
        "split-window-vertical",
        "Split Window Top and Bottom",
        "layout:split-top-and-bottom",
        capabilities.documentOpen,
        REQUIRES_DOCUMENT,
      ),
      command(
        "close-pane",
        "Close Pane",
        "layout:close-pane",
        capabilities.split,
        "Split the window first",
      ),
      command(
        "multifile-map",
        "Multifile Map",
        "layout:multifile",
        capabilities.documentOpen,
        REQUIRES_DOCUMENT,
      ),
      unavailable("font-size", "Font Size ▸", "Font scaling is later R4b/R8 work"),
      submenu(
        "appearance",
        "Appearance",
        APPEARANCE_OPTIONS.map(([value, label]) =>
          command(
            `appearance-${value}`,
            `${label}${value === appearance ? " · current" : ""}`,
            `appearance:${value}`,
            true,
            "",
          ),
        ),
      ),
      {
        id: "info-panel",
        label: "Info Panel",
        shortcut: 'Ctrl+"',
        action: "info:toggle",
      },
      unavailable(
        "focus-region",
        "Focus on Region",
        "Region focus is later map work",
        "Ctrl+Alt+Z",
      ),
      unavailable(
        "hide-alignments",
        "Hide Alignments",
        "The current adapter exposes destructive alignment removal, not non-destructive hiding",
        "Ctrl+|",
      ),
      command(
        "reverse-complement",
        "Flip / Reverse Complement",
        "edit:flip",
        capabilities.dnaDocumentOpen,
        REQUIRES_DNA,
        "Ctrl+Alt+Left",
      ),
      unavailable(
        "set-origin",
        "Set Origin…",
        "Non-zero origin rotation is refused by the document authority",
        "Ctrl+Alt+0",
      ),
    ],
  };
}
