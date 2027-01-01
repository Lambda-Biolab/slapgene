/**
 * Convert the renderer's command menu model into the serialisable tree main
 * mirrors into the macOS application menu. This is a pure mapping: available
 * commands keep their action id and capability state, unavailable rows stay
 * inert, and submenus keep their children. A trailing arrow in the renderer
 * label is a visual hint to its in-window menu; native menus draw their own
 * submenu indicator, so it is stripped here.
 */
import type { NativeMenuDefinition, NativeMenuItem } from "../../shared/ipc";
import { isAvailableMenuItem, type MenuDefinition, type MenuItemDefinition } from "./menu-model";

function nativeLabel(label: string): string {
  return label.replace(/ ▸$/u, "");
}

function nativeItem(item: MenuItemDefinition): NativeMenuItem {
  if ("items" in item) {
    return {
      kind: "submenu",
      id: item.id,
      label: nativeLabel(item.label),
      items: item.items.map(nativeItem),
    };
  }
  if (isAvailableMenuItem(item)) {
    return {
      kind: "command",
      id: item.id,
      label: nativeLabel(item.label),
      action: item.action,
      enabled: true,
    };
  }
  return { kind: "unavailable", id: item.id, label: nativeLabel(item.label) };
}

export function nativeMenusFromModel(
  menus: readonly MenuDefinition[],
): readonly NativeMenuDefinition[] {
  return menus.map((menu) => ({
    id: menu.id,
    label: menu.label,
    items: menu.items.map(nativeItem),
  }));
}
