/**
 * Native operating-system shell menu for SlapGene.
 *
 * The renderer keeps the authoritative command menu model (File/Edit/View/
 * Enzymes/...). On Windows and Linux that model renders as the in-window menu
 * bar and this module supplies a small native shell menu with the standard app
 * roles. On macOS the renderer mirrors the full command model over IPC so the
 * system menu bar carries those menus and the in-window bar is not drawn.
 *
 * The mirrored payload is untrusted: every label, id and action is validated
 * and bounded here before a menu is built. Command items deliberately carry no
 * accelerator so the renderer's existing shortcut dispatcher (which owns
 * editable-target routing, dialogs and gel refusals) remains the only keyboard
 * path. Native application-menu roles keep their native accelerators.
 */
import type { MenuItemConstructorOptions } from "electron";
import type { NativeMenuDefinition, NativeMenuItem } from "../shared/ipc";

/** The single top-level native menu; matches the application name. */
export const NATIVE_SHELL_MENU_LABEL = "SlapGene";

const MAX_NATIVE_MENUS = 16;
const MAX_NATIVE_MENU_ITEMS = 1000;
const MAX_NATIVE_MENU_DEPTH = 4;
const NATIVE_ID_LIMIT = 80;
const NATIVE_LABEL_LIMIT = 200;
const NATIVE_ACTION_LIMIT = 160;
const NATIVE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const NATIVE_ACTION_PATTERN = /^[a-z][a-z0-9-]*:[A-Za-z0-9_.:-]+$/u;

interface NativeIdentity {
  readonly id: string;
  readonly label: string;
}

function isNativeRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function isBoundedText(value: unknown, limit: number): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= limit &&
    !hasControlCharacter(value)
  );
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key));
}

function parseNativeIdentity(record: Record<string, unknown>): NativeIdentity | null {
  const { id, label } = record;
  if (!isBoundedText(id, NATIVE_ID_LIMIT) || !NATIVE_ID_PATTERN.test(id)) return null;
  if (!isBoundedText(label, NATIVE_LABEL_LIMIT)) return null;
  return { id, label };
}

function parseCommandItem(
  record: Record<string, unknown>,
  identity: NativeIdentity,
): NativeMenuItem | null {
  if (!hasOnlyKeys(record, ["kind", "id", "label", "action", "enabled"])) return null;
  const { action, enabled } = record;
  if (!isBoundedText(action, NATIVE_ACTION_LIMIT) || !NATIVE_ACTION_PATTERN.test(action)) {
    return null;
  }
  if (typeof enabled !== "boolean") return null;
  return { kind: "command", ...identity, action, enabled };
}

function parseUnavailableItem(
  record: Record<string, unknown>,
  identity: NativeIdentity,
): NativeMenuItem | null {
  if (!hasOnlyKeys(record, ["kind", "id", "label"])) return null;
  return { kind: "unavailable", ...identity };
}

function parseSubmenuItem(
  record: Record<string, unknown>,
  identity: NativeIdentity,
  depth: number,
  state: { count: number },
): NativeMenuItem | null {
  if (depth >= MAX_NATIVE_MENU_DEPTH) return null;
  if (!hasOnlyKeys(record, ["kind", "id", "label", "items"])) return null;
  const rawItems = record.items;
  if (!Array.isArray(rawItems)) return null;
  const items: NativeMenuItem[] = [];
  for (const rawItem of rawItems) {
    const item = parseNativeItem(rawItem, depth + 1, state);
    if (item === null) return null;
    items.push(item);
  }
  return { kind: "submenu", ...identity, items };
}

function parseNativeItem(
  value: unknown,
  depth: number,
  state: { count: number },
): NativeMenuItem | null {
  if (state.count >= MAX_NATIVE_MENU_ITEMS) return null;
  state.count += 1;
  if (!isNativeRecord(value)) return null;
  const identity = parseNativeIdentity(value);
  if (identity === null) return null;
  if (value.kind === "command") return parseCommandItem(value, identity);
  if (value.kind === "unavailable") return parseUnavailableItem(value, identity);
  if (value.kind === "submenu") return parseSubmenuItem(value, identity, depth, state);
  return null;
}

function parseNativeMenu(value: unknown, state: { count: number }): NativeMenuDefinition | null {
  if (!isNativeRecord(value) || !hasOnlyKeys(value, ["id", "label", "items"])) return null;
  const identity = parseNativeIdentity(value);
  if (identity === null) return null;
  const rawItems = value.items;
  if (!Array.isArray(rawItems)) return null;
  const items: NativeMenuItem[] = [];
  for (const rawItem of rawItems) {
    const item = parseNativeItem(rawItem, 0, state);
    if (item === null) return null;
    items.push(item);
  }
  return { ...identity, items };
}

/** Validate one mirrored menu tree; invalid payloads return null and change nothing. */
export function parseNativeMenus(payload: unknown): readonly NativeMenuDefinition[] | null {
  if (!Array.isArray(payload) || payload.length === 0 || payload.length > MAX_NATIVE_MENUS) {
    return null;
  }
  const state = { count: 0 };
  const menus: NativeMenuDefinition[] = [];
  for (const rawMenu of payload) {
    const menu = parseNativeMenu(rawMenu, state);
    if (menu === null) return null;
    menus.push(menu);
  }
  return menus;
}

function nativeMenuItem(
  item: NativeMenuItem,
  idPrefix: string,
  onAction?: (action: string) => void,
): MenuItemConstructorOptions {
  const id = `${idPrefix}${item.id}`;
  if (item.kind === "unavailable") {
    return { id, label: item.label, enabled: false };
  }
  if (item.kind === "submenu") {
    return {
      id,
      label: item.label,
      submenu: item.items.map((child) => nativeMenuItem(child, `${id}:`, onAction)),
    };
  }
  return {
    id,
    label: item.label,
    enabled: item.enabled,
    click: () => {
      if (item.enabled) onAction?.(item.action);
    },
  };
}

/**
 * The native application-menu template. Windows and Linux keep the one-item
 * shell menu; macOS prepends the standard application menu to the mirrored
 * renderer command menus.
 */
export function buildNativeMenuTemplate(
  platform: NodeJS.Platform,
  menus: readonly NativeMenuDefinition[] = [],
  onAction?: (action: string) => void,
): MenuItemConstructorOptions[] {
  const shellMenu = buildNativeShellMenuTemplate(platform, onAction);
  if (platform !== "darwin") return shellMenu;
  return [
    ...shellMenu,
    ...menus.map((menu) => ({
      id: `menu:${menu.id}`,
      label: menu.label,
      submenu: menu.items.map((item) => nativeMenuItem(item, `menu:${menu.id}:`, onAction)),
    })),
  ];
}

/**
 * The native shell menu for one platform. macOS gets the standard application
 * menu roles (Services, Hide, Quit) plus the full-screen toggle and an About
 * item that routes to the renderer's About dialog; Windows and Linux get the
 * shell menu with full-screen, window and quit roles.
 */
export function buildNativeShellMenuTemplate(
  platform: NodeJS.Platform,
  onAction?: (action: string) => void,
): MenuItemConstructorOptions[] {
  if (platform === "darwin") {
    return [
      {
        label: NATIVE_SHELL_MENU_LABEL,
        submenu: [
          // Reason: the native `about` role opens Electron's default panel
          // (Electron logo and version), not SlapGene's About dialog with the
          // release notices and credits.
          {
            id: "shell:about",
            label: "About SlapGene",
            click: () => onAction?.("help:about"),
          },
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
