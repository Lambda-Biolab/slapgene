import { describe, expect, it } from "vitest";

import { MENUS, isAvailableMenuItem } from "../../src/renderer/src/menu-model";
import { nativeMenusFromModel } from "../../src/renderer/src/native-menus";

describe("renderer native menu conversion", () => {
  it("keeps every menu and available command in model order", () => {
    const native = nativeMenusFromModel(MENUS);

    expect(native.map((menu) => menu.label)).toEqual(MENUS.map((menu) => menu.label));
    const file = native.find((menu) => menu.id === "file");
    const modelFile = MENUS.find((menu) => menu.id === "file");
    expect(file?.items.map((item) => item.id)).toEqual(modelFile?.items.map((item) => item.id));

    const open = file?.items.find((item) => item.id === "open-files");
    expect(open).toMatchObject({
      kind: "command",
      id: "open-files",
      label: expect.stringMatching(/^Open Files…/u),
      action: "file:open",
      enabled: true,
    });
    expect(open?.label.endsWith("⌘O")).toBe(true);
  });

  it("marks unavailable rows inert and strips the in-window submenu arrow", () => {
    const native = nativeMenusFromModel(MENUS);
    const file = native.find((menu) => menu.id === "file");
    const print = file?.items.find((item) => item.id === "print");
    expect(print).toMatchObject({ kind: "unavailable", id: "print" });
    expect(print?.label.startsWith("Print…")).toBe(true);
    expect(print?.label.endsWith("⌘P")).toBe(true);

    const openRecent = file?.items.find((item) => item.id === "open-recent");
    expect(openRecent).toEqual({
      kind: "unavailable",
      id: "open-recent",
      label: "Open Recent File",
    });

    const view = native.find((menu) => menu.id === "view");
    const appearance = view?.items.find((item) => item.id === "appearance");
    expect(appearance?.kind).toBe("submenu");
    if (appearance?.kind !== "submenu") return;
    expect(appearance.items.map((item) => item.label)).toEqual([
      "System · current",
      "Light",
      "Dark",
    ]);
    expect(appearance.items.every((item) => item.kind === "command")).toBe(true);
  });

  it("shows macOS shortcut glyphs right-aligned in the native menu label", () => {
    const native = nativeMenusFromModel(MENUS);
    const itemLabel = (menuId: string, itemId: string): string | undefined =>
      native.find((menu) => menu.id === menuId)?.items.find((item) => item.id === itemId)?.label;

    expect(itemLabel("file", "save")?.endsWith("⌘S")).toBe(true);
    expect(itemLabel("file", "save-as")?.endsWith("⇧⌘S")).toBe(true);
    expect(itemLabel("file", "save-all")?.endsWith("⌥⌘S")).toBe(true);
    expect(itemLabel("edit", "paste-reverse-complement")?.endsWith("⇧⌘V")).toBe(true);
    expect(itemLabel("edit", "select-range")?.endsWith("⌘>")).toBe(true);
    expect(itemLabel("view", "view-sequence")?.endsWith("⌘2")).toBe(true);
    expect(itemLabel("view", "reverse-complement")?.endsWith("⌥⌘←")).toBe(true);

    const modelFile = MENUS.find((menu) => menu.id === "file");
    const nativeFile = native.find((menu) => menu.id === "file");
    const labelled = (modelFile?.items ?? [])
      .filter((item) => item.shortcut !== undefined)
      .map(
        (item) => nativeFile?.items.find((nativeItem) => nativeItem.id === item.id)?.label ?? "",
      );
    // Every shortcut-bearing row in one menu ends at the same display column.
    expect(labelled.length).toBeGreaterThan(3);
    expect(new Set(labelled.map((label) => Array.from(label).length)).size).toBe(1);
  });

  it("never emits an available row without an action", () => {
    for (const menu of nativeMenusFromModel(MENUS)) {
      for (const item of menu.items) {
        if (item.kind === "command") {
          expect(item.action).toMatch(/^[a-z][a-z0-9-]*:[A-Za-z0-9_.:-]+$/u);
          expect(item.enabled).toBe(true);
        }
      }
    }
    for (const menu of MENUS) {
      for (const item of menu.items) {
        if (isAvailableMenuItem(item)) {
          expect(item.action).toMatch(/^[a-z][a-z0-9-]*:[A-Za-z0-9_.:-]+$/u);
        }
      }
    }
  });
});
