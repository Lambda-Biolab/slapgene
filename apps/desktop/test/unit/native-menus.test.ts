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
    expect(open).toEqual({
      kind: "command",
      id: "open-files",
      label: "Open Files…",
      action: "file:open",
      enabled: true,
    });
  });

  it("marks unavailable rows inert and strips the in-window submenu arrow", () => {
    const native = nativeMenusFromModel(MENUS);
    const file = native.find((menu) => menu.id === "file");
    const print = file?.items.find((item) => item.id === "print");
    expect(print).toEqual({ kind: "unavailable", id: "print", label: "Print…" });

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
