/**
 * Native operating-system shell menu for SlapGene.
 *
 * The renderer keeps the authoritative in-window command menu
 * (File/Edit/View/Enzymes/...). This module builds the small native menu that
 * Electron exposes through `Menu.setApplicationMenu`: one top-level SlapGene
 * menu, so the native menu never duplicates the renderer's command-menu
 * headings. Every command uses an Electron built-in role so labels, shortcuts
 * and window behavior stay native to the host platform.
 */
import type { MenuItemConstructorOptions } from "electron";

/** The single top-level native menu; matches the application name. */
export const NATIVE_SHELL_MENU_LABEL = "SlapGene";

/**
 * The native shell menu for one platform. macOS gets the standard application
 * menu roles (About, Services, Hide, Quit) plus the full-screen toggle;
 * Windows and Linux get the shell menu with full-screen, window and quit roles.
 */
export function buildNativeShellMenuTemplate(
  platform: NodeJS.Platform,
): MenuItemConstructorOptions[] {
  if (platform === "darwin") {
    return [
      {
        label: NATIVE_SHELL_MENU_LABEL,
        submenu: [
          { role: "about" },
          { type: "separator" },
          { role: "togglefullscreen" },
          { type: "separator" },
          { role: "services" },
          { type: "separator" },
          { role: "hide" },
          { role: "hideOthers" },
          { role: "unhide" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
    ];
  }

  return [
    {
      label: NATIVE_SHELL_MENU_LABEL,
      submenu: [
        { role: "togglefullscreen" },
        { type: "separator" },
        { role: "minimize" },
        // Reason: the renderer owns Ctrl+W for Close Tab; display the native
        // accelerator without registering it so the menu cannot steal it.
        { role: "close", registerAccelerator: false },
        { type: "separator" },
        { role: "quit" },
      ],
    },
  ];
}
