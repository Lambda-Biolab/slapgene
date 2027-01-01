import { describe, expect, it } from "vitest";
import type { MenuItemConstructorOptions } from "electron";

import {
  NATIVE_SHELL_MENU_LABEL,
  buildNativeMenuTemplate,
  buildNativeShellMenuTemplate,
  parseNativeMenus,
} from "../../src/main/native-menu";
import type { NativeMenuDefinition } from "../../src/shared/ipc";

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

    for (const role of ["togglefullscreen", "services", "hide", "hideOthers", "unhide", "quit"]) {
      expect(roles, role).toContain(role);
    }
    expect(roles).not.toContain("about");
    expect(roles).not.toContain("minimize");
    expect(roles).not.toContain("close");
  });

  it("routes the macOS About item to the renderer About dialog", () => {
    const actions: string[] = [];
    const items = submenuItems(
      buildNativeShellMenuTemplate("darwin", (a) => actions.push(a))[0] ?? {},
    );
    const about = items.find((item) => item.label === "About SlapGene");

    expect(about?.role).toBeUndefined();
    expect(typeof about?.click).toBe("function");
    (about?.click as (() => void) | undefined)?.();
    expect(actions).toEqual(["help:about"]);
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

const SAMPLE_MENUS: readonly NativeMenuDefinition[] = [
  {
    id: "file",
    label: "File",
    items: [
      {
        kind: "command",
        id: "open-files",
        label: "Open Files…",
        action: "file:open",
        enabled: true,
      },
      {
        kind: "unavailable",
        id: "print",
        label: "Print…",
      },
      {
        kind: "submenu",
        id: "appearance",
        label: "Appearance",
        items: [
          {
            kind: "command",
            id: "appearance-light",
            label: "Light",
            action: "appearance:light",
            enabled: true,
          },
        ],
      },
    ],
  },
];

describe("native macOS command menu template", () => {
  it("prepends the application menu and mirrors echoed command menus", () => {
    const clicked: string[] = [];
    const template = buildNativeMenuTemplate("darwin", SAMPLE_MENUS, (action) => {
      clicked.push(action);
    });

    expect(template.map((menu) => menu.label)).toEqual([NATIVE_SHELL_MENU_LABEL, "File"]);
    const fileItems = submenuItems(template[1] ?? {});
    expect(fileItems.map((item) => item.label)).toEqual(["Open Files…", "Print…", "Appearance"]);

    const openItem = fileItems[0];
    expect(openItem?.enabled).toBe(true);
    expect(openItem?.accelerator).toBeUndefined();
    (openItem?.click as (() => void) | undefined)?.();
    expect(clicked).toEqual(["file:open"]);

    const printItem = fileItems[1];
    expect(printItem?.enabled).toBe(false);
    expect(printItem?.click).toBeUndefined();

    const appearanceItem = fileItems[2];
    expect(appearanceItem?.accelerator).toBeUndefined();
    expect(submenuItems(appearanceItem ?? {}).map((item) => item.label)).toEqual(["Light"]);
  });

  it("keeps the single shell menu on Windows and Linux even when menus are supplied", () => {
    for (const platform of ["win32", "linux"] as const) {
      const template = buildNativeMenuTemplate(platform, SAMPLE_MENUS);
      expect(
        template.map((menu) => menu.label),
        platform,
      ).toEqual([NATIVE_SHELL_MENU_LABEL]);
    }
  });

  it("validates a mirrored menu tree and refuses malformed payloads", () => {
    expect(parseNativeMenus(SAMPLE_MENUS)).toEqual(SAMPLE_MENUS);

    const validCommand = {
      id: "file",
      label: "File",
      items: [
        {
          kind: "command",
          id: "open-files",
          label: "Open Files…",
          action: "file:open",
          enabled: true,
        },
      ],
    };
    expect(parseNativeMenus([validCommand])).not.toBeNull();
    expect(parseNativeMenus([])).toBeNull();
    expect(parseNativeMenus("not menus")).toBeNull();
    expect(parseNativeMenus([{ ...validCommand, extra: true }])).toBeNull();
    expect(
      parseNativeMenus([
        {
          ...validCommand,
          items: [{ ...validCommand.items[0], action: "not an action" }],
        },
      ]),
    ).toBeNull();
    expect(
      parseNativeMenus([
        { ...validCommand, items: [{ ...validCommand.items[0], enabled: "yes" }] },
      ]),
    ).toBeNull();
    expect(
      parseNativeMenus([
        {
          ...validCommand,
          items: [{ kind: "submenu", id: "nested", label: "Nested", items: "wrong" }],
        },
      ]),
    ).toBeNull();
  });
});
