import { describe, expect, it } from "vitest";
import type { MenuItemConstructorOptions } from "electron";

import { NATIVE_SHELL_MENU_LABEL, buildNativeShellMenuTemplate } from "../../src/main/native-menu";

/** The renderer's custom menu headings the native shell menu must not repeat. */
const RENDERER_HEADINGS = ["File", "Edit", "View", "Window"] as const;

function submenuItems(menu: MenuItemConstructorOptions): readonly MenuItemConstructorOptions[] {
  return Array.isArray(menu.submenu) ? menu.submenu : [];
}

function rolesOf(items: readonly MenuItemConstructorOptions[]): readonly string[] {
  return items.flatMap((item) => (item.role === undefined ? [] : [item.role]));
}

describe("native shell menu template", () => {
  for (const platform of ["darwin", "win32", "linux"] as const) {
    it(`exposes one SlapGene shell menu with full-screen and quit on ${platform}`, () => {
      const template = buildNativeShellMenuTemplate(platform);

      expect(template.map((menu) => menu.label)).toEqual([NATIVE_SHELL_MENU_LABEL]);
      for (const heading of RENDERER_HEADINGS) {
        expect(template.map((menu) => menu.label)).not.toContain(heading);
      }

      const roles = rolesOf(submenuItems(template[0] ?? {}));
      expect(roles.filter((role) => role === "togglefullscreen")).toHaveLength(1);
      expect(roles).toContain("quit");
    });
  }

  it("uses the standard macOS application-menu roles", () => {
    const roles = rolesOf(submenuItems(buildNativeShellMenuTemplate("darwin")[0] ?? {}));

    for (const role of [
      "about",
      "togglefullscreen",
      "services",
      "hide",
      "hideOthers",
      "unhide",
      "quit",
    ]) {
      expect(roles, role).toContain(role);
    }
    expect(roles).not.toContain("minimize");
    expect(roles).not.toContain("close");
  });

  it("uses native window and quit roles on Windows and Linux without stealing Ctrl+W", () => {
    for (const platform of ["win32", "linux"] as const) {
      const items = submenuItems(buildNativeShellMenuTemplate(platform)[0] ?? {});
      const roles = rolesOf(items);

      expect(roles, platform).toEqual(
        expect.arrayContaining(["togglefullscreen", "minimize", "close", "quit"]),
      );
      expect(roles, platform).not.toContain("services");
      expect(roles, platform).not.toContain("hide");
      const close = items.find((item) => item.role === "close");
      expect(close?.registerAccelerator, platform).toBe(false);
    }
  });
});
