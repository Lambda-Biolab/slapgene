/**
 * Menu composition point.
 *
 * Each menu owns one file, so a feature slice edits only the menu it changes.
 * `buildMenus` keeps the reference ten-menu order and is the single place that
 * turns the current capabilities into the tree the menu bar renders.
 */
import { VIEW_IDS, type ViewId } from "../shell-state";
import type { ThemePreference } from "../../../shared/ipc";
import type { EnzymeSetMenuItem } from "../enzyme-set-model";
import {
  NO_DOCUMENT_CAPABILITIES,
  type AvailableMenuItem,
  type MenuActionId,
  type MenuCapabilities,
  type MenuDefinition,
  type MenuItemDefinition,
} from "./shared";
import { actionsMenu } from "./actions";
import { editMenu } from "./edit";
import { enzymesMenu } from "./enzymes";
import { featuresMenu } from "./features";
import { fileMenu } from "./file";
import { helpMenu } from "./help";
import { primersMenu } from "./primers";
import { toolsMenu } from "./tools";
import { viewMenu } from "./view";
import { windowMenu } from "./window";

export * from "./shared";

export function buildMenus(
  capabilities: MenuCapabilities,
  enzymeSets: readonly EnzymeSetMenuItem[] = [],
  appearance: ThemePreference = "system",
): readonly MenuDefinition[] {
  return [
    fileMenu(capabilities),
    editMenu(capabilities),
    viewMenu(capabilities, appearance),
    enzymesMenu(capabilities, enzymeSets),
    featuresMenu(capabilities),
    primersMenu(capabilities),
    actionsMenu(capabilities),
    toolsMenu(capabilities),
    windowMenu(),
    helpMenu(),
  ];
}

/** The empty-shell menu model, kept for callers that only need the tree. */
export const MENUS: readonly MenuDefinition[] = buildMenus(NO_DOCUMENT_CAPABILITIES);

export function isAvailableMenuItem(item: MenuItemDefinition): item is AvailableMenuItem {
  return "action" in item;
}

export function viewForMenuAction(action: MenuActionId): ViewId | null {
  if (!action.startsWith("view:")) return null;
  return action.slice("view:".length) as ViewId;
}

/** Runtime guard that every view id has exactly one menu entry. */
export const VIEW_MENU_ACTIONS: readonly MenuActionId[] = VIEW_IDS.map(
  (view) => `view:${view}` as const,
);
