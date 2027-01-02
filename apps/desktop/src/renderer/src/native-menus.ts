/**
 * Convert the renderer's command menu model into the serialisable tree main
 * mirrors into the macOS application menu. This is a pure mapping: available
 * commands keep their action id and capability state, unavailable rows stay
 * inert, and submenus keep their children. A trailing arrow in the renderer
 * label is a visual hint to its in-window menu; native menus draw their own
 * submenu indicator, so it is stripped here.
 *
 * macOS shows a shortcut only when a native menu item registers it as an
 * accelerator, and a registered accelerator would bypass the renderer's
 * shortcut dispatcher and steal keys from dialogs and editable fields. The
 * shortcut is therefore drawn as right-aligned glyph text inside the item's
 * label instead: native NSMenuItem APIs cannot separate display from
 * registration.
 */
import type { NativeMenuDefinition, NativeMenuItem } from "../../shared/ipc";
import { isAvailableMenuItem, type MenuDefinition, type MenuItemDefinition } from "./menu-model";

const SHORTCUT_GAP_COLUMNS = 3;
const EN_SPACE = "\u2002";

const MODIFIER_ORDER = ["alt", "shift", "cmd"] as const;
const MODIFIER_GLYPHS: Readonly<Record<(typeof MODIFIER_ORDER)[number], string>> = {
  alt: "⌥",
  shift: "⇧",
  cmd: "⌘",
};

const KEY_GLYPHS: Readonly<Record<string, string>> = {
  left: "←",
  right: "→",
  up: "↑",
  down: "↓",
  enter: "↩",
  return: "↩",
  tab: "⇥",
  escape: "⎋",
  space: "␣",
  backspace: "⌫",
  delete: "⌦",
  plus: "+",
};

function modifierOf(token: string): (typeof MODIFIER_ORDER)[number] | null {
  switch (token.toLowerCase()) {
    case "ctrl":
    case "control":
    case "cmd":
    case "command":
    case "meta":
      return "cmd";
    case "alt":
    case "option":
      return "alt";
    case "shift":
      return "shift";
    default:
      return null;
  }
}

/** Format one renderer shortcut (`Ctrl+Shift+S`) as macOS menu glyphs (`⇧⌘S`). */
function macShortcutGlyphs(shortcut: string): string {
  const tokens = shortcut.split("+").filter((token) => token.length > 0);
  const modifiers = new Set<(typeof MODIFIER_ORDER)[number]>();
  const keyTokens: string[] = [];
  for (const token of tokens) {
    const modifier = modifierOf(token);
    if (modifier === null) keyTokens.push(token);
    else modifiers.add(modifier);
  }
  const modifierText = MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier))
    .map((modifier) => MODIFIER_GLYPHS[modifier])
    .join("");
  const keyText = keyTokens
    .map((token) => {
      const glyph = KEY_GLYPHS[token.toLowerCase()];
      if (glyph !== undefined) return glyph;
      return token.length === 1 ? token.toUpperCase() : token;
    })
    .join("");
  return `${modifierText}${keyText}`;
}

function displayWidth(text: string): number {
  return Array.from(text).length;
}

function nativeLabel(label: string): string {
  return label.replace(/ ▸$/u, "");
}

interface LabelledItem {
  readonly item: MenuItemDefinition;
  readonly label: string;
  /** Formatted shortcut glyphs, or null when the item has no shortcut. */
  readonly shortcut: string | null;
}

function labelledItems(items: readonly MenuItemDefinition[]): readonly LabelledItem[] {
  return items.map((item) => ({
    item,
    label: nativeLabel(item.label),
    shortcut: item.shortcut === undefined ? null : macShortcutGlyphs(item.shortcut),
  }));
}

function alignedLabel(
  label: string,
  shortcut: string | null,
  labelWidth: number,
  shortcutWidth: number,
): string {
  if (shortcut === null) return label;
  const padding =
    labelWidth +
    SHORTCUT_GAP_COLUMNS +
    shortcutWidth -
    displayWidth(label) -
    displayWidth(shortcut);
  return `${label}${EN_SPACE.repeat(Math.max(SHORTCUT_GAP_COLUMNS, padding))}${shortcut}`;
}

function nativeItem(item: MenuItemDefinition, label: string): NativeMenuItem {
  if ("items" in item) {
    return {
      kind: "submenu",
      id: item.id,
      label,
      items: nativeItems(item.items),
    };
  }
  if (isAvailableMenuItem(item)) {
    return {
      kind: "command",
      id: item.id,
      label,
      action: item.action,
      enabled: true,
    };
  }
  return { kind: "unavailable", id: item.id, label };
}

function nativeItems(items: readonly MenuItemDefinition[]): readonly NativeMenuItem[] {
  const entries = labelledItems(items);
  const labelWidth = Math.max(0, ...entries.map((entry) => displayWidth(entry.label)));
  const shortcutWidth = Math.max(
    0,
    ...entries.map((entry) => (entry.shortcut === null ? 0 : displayWidth(entry.shortcut))),
  );
  return entries.map((entry) =>
    nativeItem(entry.item, alignedLabel(entry.label, entry.shortcut, labelWidth, shortcutWidth)),
  );
}

export function nativeMenusFromModel(
  menus: readonly MenuDefinition[],
): readonly NativeMenuDefinition[] {
  return menus.map((menu) => ({
    id: menu.id,
    label: menu.label,
    items: nativeItems(menu.items),
  }));
}
