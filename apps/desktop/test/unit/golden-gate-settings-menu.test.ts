/**
 * Golden Gate Settings menu command and dispatch.
 *
 * The Actions menu entry is a real available command with the same DNA
 * document capability as the Golden Gate actions, and its handler opens the
 * Golden Gate Settings dialog through the dialog setters. No document leaves
 * it unavailable with the shared reason.
 */
import { describe, expect, it } from "vitest";

import type { MenuActionDeps } from "../../src/renderer/src/menu/action-deps";
import { runMenuAction } from "../../src/renderer/src/menu/dispatch";
import { menuActionHandlers } from "../../src/renderer/src/menu/action-handlers";
import {
  buildMenus,
  isAvailableMenuItem,
  type MenuCapabilities,
  type MenuItemDefinition,
} from "../../src/renderer/src/menu-model";

const WITH_DNA: MenuCapabilities = {
  documentOpen: true,
  canUndo: false,
  canRedo: false,
  canSave: false,
  canSaveAs: false,
  canSaveAll: false,
  canClose: false,
  hasSelection: false,
  hasPrimerSelection: false,
  split: false,
  dnaDocumentOpen: true,
  proteinDocumentOpen: false,
  primerSelected: false,
  featureSelected: false,
  translationSelected: false,
  enzymeSiteSelected: false,
  enzymeSiteHighlighted: false,
  enzymeHidden: false,
  enzymeSelection: false,
};

const WITHOUT_DOCUMENT: MenuCapabilities = {
  ...WITH_DNA,
  documentOpen: false,
  dnaDocumentOpen: false,
};

function findSettingsItem(capabilities: MenuCapabilities): MenuItemDefinition {
  const actions = buildMenus(capabilities).find((menu) => menu.id === "actions");
  const item = actions?.items.find((candidate) => candidate.id === "golden-gate-settings");
  if (item === undefined) throw new Error("Actions menu has no golden-gate-settings item");
  return item;
}

describe("Golden Gate Settings menu action", () => {
  it("is an available Actions command with a DNA document open", () => {
    const item = findSettingsItem(WITH_DNA);
    expect(item.label).toBe("Golden Gate Assembly — Settings…");
    expect(isAvailableMenuItem(item)).toBe(true);
    if (!isAvailableMenuItem(item)) return;
    expect(item.action).toBe("actions:golden-gate-settings");
  });

  it("is unavailable with the shared DNA reason when no DNA document is open", () => {
    const item = findSettingsItem(WITHOUT_DOCUMENT);
    expect(isAvailableMenuItem(item)).toBe(false);
    if (isAvailableMenuItem(item)) return;
    expect("reason" in item ? item.reason : "").toBe("Open a DNA document first");
  });

  it("dispatches the action to open the Golden Gate Settings dialog", () => {
    const opened: boolean[] = [];
    const deps = {
      gelActive: false,
      ui: {
        setGoldenGateSettingsOpen: (open: boolean) => {
          opened.push(open);
        },
      },
      commands: {},
    } as unknown as MenuActionDeps;

    runMenuAction("actions:golden-gate-settings", deps);
    expect(opened).toEqual([true]);
    expect(menuActionHandlers(deps).get("actions:golden-gate-settings")).toBeTypeOf("function");
  });
});
