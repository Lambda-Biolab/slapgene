/**
 * The menu action table, proven complete against the declared union.
 *
 * The handler table is one literal per menu family, merged at call time. A
 * split that loses an entry, shadows one with a duplicate, or invents an id the
 * menu model never declares is invisible in review and silent at runtime: the
 * command simply does nothing. These tests are the mechanical check.
 *
 * The union itself is read from `menu/shared.ts` with the TypeScript parser, not
 * copied here. A second hand-kept list of ids in this file would be a second
 * thing to update and would prove nothing about the first. The parser is
 * syntactic on purpose: no program, no type checker, one file, so the test stays
 * fast and cannot fail for reasons other than the union changing shape.
 *
 * The dependency value is structural. The family builders read `ui` and
 * `commands` when a handler runs, never while building the table, so an empty
 * pair of bags is enough to enumerate the entries; no DOM exists in this suite.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import { ENZYME_SET_ACTION_PREFIX } from "../../src/renderer/src/enzyme-set-model";
import { VIEW_IDS } from "../../src/renderer/src/shell-state";
import { viewForMenuAction } from "../../src/renderer/src/menu-model";
import type { MenuActionId } from "../../src/renderer/src/menu-model";
import type { MenuActionDeps } from "../../src/renderer/src/menu/action-deps";
import { menuActionHandlers } from "../../src/renderer/src/menu/action-handlers";
import { annotationHandlers } from "../../src/renderer/src/menu/handlers-annotations";
import { fileEditHandlers } from "../../src/renderer/src/menu/handlers-file-edit";
import { toolHandlers } from "../../src/renderer/src/menu/handlers-tools";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SHARED_MENU_PATH = path.resolve(TEST_DIR, "../../src/renderer/src/menu/shared.ts");

/**
 * An empty dependency pair. Only the two bags the builders destructure are
 * present; nothing here runs a handler, so the missing members are never read.
 */
const DEPS = { ui: {}, commands: {} } as unknown as MenuActionDeps;

type HandlerEntry = readonly [MenuActionId, () => void];

/** The union's two shapes: an exact id, and a family the dispatch handles. */
interface MenuActionUnion {
  readonly literals: readonly string[];
  readonly families: readonly string[];
}

function isMenuActionIdAlias(node: ts.Statement): node is ts.TypeAliasDeclaration {
  return ts.isTypeAliasDeclaration(node) && node.name.text === "MenuActionId";
}

/** Every id the menu model declares, read from the declaration itself. */
function readMenuActionUnion(): MenuActionUnion {
  const file = ts.createSourceFile(
    SHARED_MENU_PATH,
    readFileSync(SHARED_MENU_PATH, "utf8"),
    ts.ScriptTarget.ES2022,
    true,
  );
  const alias = file.statements.find(isMenuActionIdAlias);
  if (alias === undefined) {
    throw new Error("menu/shared.ts no longer declares the MenuActionId union");
  }
  if (!ts.isUnionTypeNode(alias.type)) {
    throw new Error("MenuActionId is no longer a union of literals and families");
  }
  const literals: string[] = [];
  const families: string[] = [];
  for (const member of alias.type.types) {
    if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) {
      literals.push(member.literal.text);
    } else if (ts.isTemplateLiteralTypeNode(member)) {
      families.push(member.head.text);
    } else {
      throw new Error(
        `MenuActionId member ${member.getText(file)} is neither a literal nor a template family`,
      );
    }
  }
  return { literals, families };
}

let cachedUnion: MenuActionUnion | undefined;

function menuActionUnion(): MenuActionUnion {
  cachedUnion ??= readMenuActionUnion();
  return cachedUnion;
}

function allEntries(): readonly HandlerEntry[] {
  return [...fileEditHandlers(DEPS), ...annotationHandlers(DEPS), ...toolHandlers(DEPS)];
}

/** True when the action belongs to one of the given menu prefixes. */
function inFamily(
  action: MenuActionId,
  prefixes: readonly string[],
  exact: readonly string[] = [],
): boolean {
  return exact.includes(action) || prefixes.some((prefix) => action.startsWith(prefix));
}

describe("menu action table", () => {
  it("merges every family into one table of 109 entries", () => {
    // The original 100 entries plus the nine Gateway commands; the three
    // appearance commands are the View menu's submenu, one entry per stored
    // preference.
    expect(menuActionHandlers(DEPS).size).toBe(109);
  });

  it("holds each entry exactly once across the three families", () => {
    const tables = [fileEditHandlers(DEPS), annotationHandlers(DEPS), toolHandlers(DEPS)];
    const keys = tables.flat().map(([action]) => action);

    // A duplicate key in two tables is silently overwritten by the Map, so the
    // merged size shrinking below the sum is the only trace of it.
    expect(new Set(keys).size).toBe(keys.length);
    expect(tables.reduce((total, table) => total + table.length, 0)).toBe(
      menuActionHandlers(DEPS).size,
    );
  });

  it("gives every entry an id the menu model declares", () => {
    const { literals, families } = menuActionUnion();
    const declared = new Set(literals);

    for (const [action] of allEntries()) {
      const known = declared.has(action) || families.some((prefix) => action.startsWith(prefix));
      expect(known, action).toBe(true);
    }
  });

  it("reaches every declared action through the table or the dispatch fallbacks", () => {
    const { literals, families } = menuActionUnion();
    const merged = menuActionHandlers(DEPS);
    // The parse found the real union, not an empty or truncated copy of it.
    // Every declared literal is an exact table entry (`view:` ids are a template
    // family, so they are not literals), so a lost row or a half-read file is
    // visible here instead of hiding behind a floor.
    expect(literals.length).toBe(menuActionHandlers(DEPS).size);
    expect(families.length).toBeGreaterThan(0);

    for (const action of literals) {
      const handled = merged.has(action as MenuActionId);
      const viaView = viewForMenuAction(action as MenuActionId) !== null;
      expect(handled || viaView, action).toBe(true);
    }

    for (const family of families) {
      if (family === ENZYME_SET_ACTION_PREFIX) {
        // `runMenuAction` applies a saved set before it consults any table, so
        // no entry may take that family's name and shadow the branch.
        expect([...merged.keys()].some((key) => key.startsWith(family))).toBe(false);
        continue;
      }
      if (family === "view:") {
        for (const view of VIEW_IDS) {
          expect(viewForMenuAction(`view:${view}`)).toBe(view);
        }
        expect([...merged.keys()].some((key) => key.startsWith(family))).toBe(false);
        continue;
      }
      throw new Error(`no reachability rule for the MenuActionId family ${family}`);
    }
  });

  it("sets the typed gatewayCommand for every one of the nine Gateway actions", () => {
    const setGatewayCommand = vi.fn();
    const deps = { ui: { setGatewayCommand }, commands: {} } as unknown as MenuActionDeps;
    const handlers = new Map(toolHandlers(deps));
    const expected = [
      ["actions:gateway-bp", { mode: "bp", arity: 1 }],
      ["actions:gateway-lr-1", { mode: "lr", arity: 1 }],
      ["actions:gateway-lr-2", { mode: "lr", arity: 2 }],
      ["actions:gateway-lr-3", { mode: "lr", arity: 3 }],
      ["actions:gateway-lr-4", { mode: "lr", arity: 4 }],
      ["actions:gateway-bp-lr-1", { mode: "bp-lr", arity: 1 }],
      ["actions:gateway-bp-lr-2", { mode: "bp-lr", arity: 2 }],
      ["actions:gateway-bp-lr-3", { mode: "bp-lr", arity: 3 }],
      ["actions:gateway-bp-lr-4", { mode: "bp-lr", arity: 4 }],
    ] as const;
    for (const [action, command] of expected) {
      setGatewayCommand.mockClear();
      const handler = handlers.get(action);
      expect(handler, action).toBeDefined();
      handler?.();
      expect(setGatewayCommand).toHaveBeenCalledWith(command);
    }
  });

  it("keeps each family to its own menu prefixes", () => {
    const fileEdit = fileEditHandlers(DEPS);
    const annotations = annotationHandlers(DEPS);
    const tools = toolHandlers(DEPS);

    for (const [action] of fileEdit) {
      expect(
        inFamily(action, ["file:", "edit:", "layout:", "appearance:"], ["info:toggle"]),
        action,
      ).toBe(true);
    }
    for (const [action] of annotations) {
      expect(inFamily(action, ["primers:", "features:"]), action).toBe(true);
    }
    for (const [action] of tools) {
      expect(inFamily(action, ["tools:", "actions:", "help:", "enzymes:"]), action).toBe(true);
    }
  });
});
