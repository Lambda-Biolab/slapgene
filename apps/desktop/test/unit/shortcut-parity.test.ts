/**
 * Independent screenshot-derived shortcut parity matrix.
 *
 * The rows are transcribed from the seven SnapGene reference menus and the
 * accepted parity plan, not generated from the renderer binding table. Each row
 * states its expected disposition: an implemented menu command, or an
 * explicitly deferred screenshot command that stays unavailable with its
 * accelerator shown only as a reference hint.
 */
import type { MoleculeDocument, Span } from "@slapgene/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildMenus,
  isAvailableMenuItem,
  type MenuCapabilities,
  type MenuDefinition,
  type MenuItemDefinition,
} from "../../src/renderer/src/menu-model";
import type { DocumentStore } from "../../src/renderer/src/document-store";
import type { ShellShortcutHost } from "../../src/renderer/src/shortcut-bindings";
import { handleShellKeyDown } from "../../src/renderer/src/shortcut-dispatch";

type Effect =
  | { readonly kind: "menu"; readonly action: string }
  | { readonly kind: "shortcut"; readonly command: string }
  | { readonly kind: "view"; readonly view: string }
  | { readonly kind: "split" }
  | { readonly kind: "info" }
  | { readonly kind: "flip" };

interface SupportedRow {
  readonly menu: string;
  readonly item: string;
  readonly shortcut: string;
  readonly key: string;
  readonly shift?: boolean;
  readonly alt?: boolean;
  readonly effect: Effect;
}

interface DeferredRow {
  readonly menu: string;
  readonly item: string;
  readonly shortcut: string;
}

const SUPPORTED: readonly SupportedRow[] = [
  {
    menu: "file",
    item: "new-dna",
    shortcut: "Ctrl+N",
    key: "n",
    effect: { kind: "menu", action: "file:new-dna" },
  },
  {
    menu: "file",
    item: "new-from-selection",
    shortcut: "Ctrl+Shift+N",
    key: "n",
    shift: true,
    effect: { kind: "menu", action: "file:new-from-selection" },
  },
  {
    menu: "file",
    item: "open-files",
    shortcut: "Ctrl+O",
    key: "o",
    effect: { kind: "menu", action: "file:open" },
  },
  {
    menu: "file",
    item: "close-tab",
    shortcut: "Ctrl+W",
    key: "w",
    effect: { kind: "menu", action: "file:close" },
  },
  {
    menu: "file",
    item: "save",
    shortcut: "Ctrl+S",
    key: "s",
    effect: { kind: "menu", action: "file:save" },
  },
  {
    menu: "file",
    item: "save-as",
    shortcut: "Ctrl+Shift+S",
    key: "s",
    shift: true,
    effect: { kind: "menu", action: "file:save-as" },
  },
  {
    menu: "edit",
    item: "undo",
    shortcut: "Ctrl+Z",
    key: "z",
    effect: { kind: "shortcut", command: "undo" },
  },
  {
    menu: "edit",
    item: "redo",
    shortcut: "Ctrl+Shift+Z",
    key: "z",
    shift: true,
    effect: { kind: "shortcut", command: "redo" },
  },
  {
    menu: "edit",
    item: "cut",
    shortcut: "Ctrl+X",
    key: "x",
    effect: { kind: "shortcut", command: "cut" },
  },
  {
    menu: "edit",
    item: "copy",
    shortcut: "Ctrl+C",
    key: "c",
    effect: { kind: "shortcut", command: "copy" },
  },
  {
    menu: "edit",
    item: "paste",
    shortcut: "Ctrl+V",
    key: "v",
    effect: { kind: "shortcut", command: "paste" },
  },
  {
    menu: "edit",
    item: "select-all",
    shortcut: "Ctrl+A",
    key: "a",
    effect: { kind: "shortcut", command: "select-all" },
  },
  { menu: "view", item: "split-window", shortcut: "Ctrl+/", key: "/", effect: { kind: "split" } },
  {
    menu: "view",
    item: "view-map",
    shortcut: "Ctrl+1",
    key: "1",
    effect: { kind: "view", view: "map" },
  },
  {
    menu: "view",
    item: "view-sequence",
    shortcut: "Ctrl+2",
    key: "2",
    effect: { kind: "view", view: "sequence" },
  },
  {
    menu: "view",
    item: "view-enzymes",
    shortcut: "Ctrl+3",
    key: "3",
    effect: { kind: "view", view: "enzymes" },
  },
  {
    menu: "view",
    item: "view-features",
    shortcut: "Ctrl+4",
    key: "4",
    effect: { kind: "view", view: "features" },
  },
  {
    menu: "view",
    item: "view-primers",
    shortcut: "Ctrl+5",
    key: "5",
    effect: { kind: "view", view: "primers" },
  },
  {
    menu: "view",
    item: "view-history",
    shortcut: "Ctrl+6",
    key: "6",
    effect: { kind: "view", view: "history" },
  },
  { menu: "view", item: "info-panel", shortcut: 'Ctrl+"', key: '"', effect: { kind: "info" } },
  {
    menu: "view",
    item: "reverse-complement",
    shortcut: "Ctrl+Alt+Left",
    key: "ArrowLeft",
    alt: true,
    effect: { kind: "flip" },
  },
  {
    menu: "enzymes",
    item: "choose-enzymes",
    shortcut: "Ctrl+E",
    key: "e",
    effect: { kind: "menu", action: "enzymes:choose" },
  },
  {
    menu: "enzymes",
    item: "restriction-enzymes",
    shortcut: "Ctrl+Shift+E",
    key: "e",
    shift: true,
    effect: { kind: "menu", action: "view:enzymes" },
  },
  {
    menu: "features",
    item: "add-feature",
    shortcut: "Ctrl+T",
    key: "t",
    effect: { kind: "menu", action: "features:add" },
  },
  {
    menu: "actions",
    item: "pcr",
    shortcut: "Ctrl+D",
    key: "d",
    effect: { kind: "menu", action: "actions:pcr" },
  },
  {
    menu: "actions",
    item: "mutagenesis",
    shortcut: "Ctrl+J",
    key: "j",
    effect: { kind: "menu", action: "actions:mutagenesis" },
  },
  {
    menu: "tools",
    item: "agarose-gel",
    shortcut: "Ctrl+Shift+G",
    key: "g",
    shift: true,
    effect: { kind: "menu", action: "tools:gel" },
  },
  {
    menu: "tools",
    item: "dna-calculations",
    shortcut: "Ctrl+Shift+M",
    key: "m",
    shift: true,
    effect: { kind: "menu", action: "tools:dna-calculations" },
  },
  // Gap dispositions implemented in this slice.
  {
    menu: "file",
    item: "close-all-windows",
    shortcut: "Ctrl+Shift+W",
    key: "w",
    shift: true,
    effect: { kind: "menu", action: "file:close-all" },
  },
  {
    menu: "file",
    item: "save-all",
    shortcut: "Ctrl+Alt+S",
    key: "s",
    alt: true,
    effect: { kind: "menu", action: "file:save-all" },
  },
  {
    menu: "edit",
    item: "paste-reverse-complement",
    shortcut: "Ctrl+Shift+V",
    key: "v",
    shift: true,
    effect: { kind: "menu", action: "edit:paste-reverse-complement" },
  },
  {
    menu: "edit",
    item: "select-range",
    shortcut: "Ctrl+>",
    key: ">",
    shift: true,
    effect: { kind: "menu", action: "edit:select-range" },
  },
  {
    menu: "edit",
    item: "invert-selection",
    shortcut: "Ctrl+Shift+I",
    key: "i",
    shift: true,
    effect: { kind: "menu", action: "edit:invert-selection" },
  },
  {
    menu: "edit",
    item: "go-to",
    shortcut: "Ctrl+G",
    key: "g",
    effect: { kind: "menu", action: "edit:go-to" },
  },
  {
    menu: "features",
    item: "duplicate-feature",
    shortcut: "Ctrl+Shift+T",
    key: "t",
    shift: true,
    effect: { kind: "menu", action: "features:duplicate" },
  },
];

const DEFERRED: readonly DeferredRow[] = [
  { menu: "file", item: "new-protein", shortcut: "Ctrl+Alt+N" },
  { menu: "file", item: "page-setup", shortcut: "Ctrl+Shift+P" },
  { menu: "file", item: "print", shortcut: "Ctrl+P" },
  { menu: "edit", item: "make-uppercase", shortcut: "Ctrl+Shift+U" },
  { menu: "edit", item: "make-lowercase", shortcut: "Ctrl+Shift+L" },
  { menu: "edit", item: "set-dna-color", shortcut: "Ctrl+Shift+K" },
  { menu: "view", item: "hide-alignments", shortcut: "Ctrl+|" },
  { menu: "view", item: "focus-region", shortcut: "Ctrl+Alt+Z" },
  { menu: "view", item: "set-origin", shortcut: "Ctrl+Alt+0" },
  { menu: "actions", item: "make-protein", shortcut: "Ctrl+K" },
];

const FULL: MenuCapabilities = {
  documentOpen: true,
  canUndo: true,
  canRedo: true,
  canSave: true,
  canSaveAs: true,
  canSaveAll: true,
  canClose: true,
  hasSelection: true,
  hasPrimerSelection: false,
  split: true,
  dnaDocumentOpen: true,
  proteinDocumentOpen: false,
  primerSelected: true,
  featureSelected: true,
  translationSelected: true,
  enzymeSiteSelected: true,
  enzymeSiteHighlighted: true,
  enzymeHidden: true,
  enzymeSelection: true,
};

function itemAt(menuId: string, itemId: string): MenuItemDefinition {
  const menu: MenuDefinition | undefined = buildMenus(FULL).find((entry) => entry.id === menuId);
  const item = menu?.items.find((entry) => entry.id === itemId);
  if (item === undefined) throw new Error(`${menuId} has no ${itemId} item`);
  return item;
}

interface StoreDouble {
  readonly selectionForActive: () => { readonly spans: readonly Span[]; readonly caret: null };
  readonly selectedPrimerForActive: () => null;
  readonly reverseComplement: ReturnType<typeof vi.fn>;
}

function fakeHost(): {
  readonly host: ShellShortcutHost;
  readonly store: StoreDouble;
  readonly calls: Record<string, ReturnType<typeof vi.fn>>;
} {
  const store: StoreDouble = {
    selectionForActive: () => ({ spans: [{ kind: "range", start: 1, end: 3 }], caret: null }),
    selectedPrimerForActive: () => null,
    reverseComplement: vi.fn(),
  };
  const calls = {
    toggleSplit: vi.fn(),
    changeView: vi.fn(),
    toggleInfoPanel: vi.fn(),
    refuseForGel: vi.fn(),
    executeShortcut: vi.fn(),
    executeMenuAction: vi.fn(),
    setInsertLigationMode: vi.fn(),
  };
  const host: ShellShortcutHost = {
    store: store as unknown as DocumentStore,
    platform: "linux",
    gelActive: false,
    menuOpen: false,
    dialogOpen: false,
    cloningDialogOpen: false,
    dnaDocumentOpen: true,
    activeDocumentId: "doc-parity",
    activeDocumentModel: {} as MoleculeDocument,
    ...calls,
  };
  return { host, store, calls };
}

function keydown(row: SupportedRow): KeyboardEvent {
  return {
    key: row.key,
    ctrlKey: true,
    metaKey: false,
    altKey: row.alt ?? false,
    shiftKey: row.shift ?? false,
    repeat: false,
    target: null,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as KeyboardEvent;
}

beforeEach(() => {
  vi.stubGlobal("HTMLElement", class {});
  vi.stubGlobal("document", { activeElement: null });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("screenshot shortcut parity matrix", () => {
  it("exposes every supported reference shortcut on its menu item with the expected action", () => {
    for (const row of SUPPORTED) {
      const item = itemAt(row.menu, row.item);
      expect(isAvailableMenuItem(item), `${row.menu}/${row.item}`).toBe(true);
      if (!isAvailableMenuItem(item)) continue;
      expect(item.shortcut, `${row.menu}/${row.item}`).toBe(row.shortcut);
      const expectedAction = row.effect.kind === "menu" ? row.effect.action : undefined;
      if (expectedAction !== undefined) {
        expect(item.action, `${row.menu}/${row.item}`).toBe(expectedAction);
      }
    }
  });

  it("dispatches every supported reference shortcut to its declared effect once", () => {
    for (const row of SUPPORTED) {
      const { host, store, calls } = fakeHost();
      handleShellKeyDown(host, keydown(row));
      const label = `${row.shortcut} ${row.menu}/${row.item}`;
      if (row.effect.kind === "menu") {
        expect(calls.executeMenuAction, label).toHaveBeenCalledExactlyOnceWith(row.effect.action);
      } else if (row.effect.kind === "shortcut") {
        expect(calls.executeShortcut, label).toHaveBeenCalledExactlyOnceWith(row.effect.command);
      } else if (row.effect.kind === "view") {
        expect(calls.changeView, label).toHaveBeenCalledExactlyOnceWith(row.effect.view);
      } else if (row.effect.kind === "split") {
        expect(calls.toggleSplit, label).toHaveBeenCalledExactlyOnceWith();
      } else if (row.effect.kind === "info") {
        expect(calls.toggleInfoPanel, label).toHaveBeenCalledExactlyOnceWith();
      } else {
        expect(store.reverseComplement, label).toHaveBeenCalledExactlyOnceWith();
      }
    }
  });

  it("keeps every deferred screenshot command unavailable instead of reassigning its shortcut", () => {
    for (const row of DEFERRED) {
      const item = itemAt(row.menu, row.item);
      expect(isAvailableMenuItem(item), `${row.menu}/${row.item}`).toBe(false);
      expect(item.shortcut, `${row.menu}/${row.item}`).toBe(row.shortcut);
      if (isAvailableMenuItem(item)) continue;
      if ("reason" in item) expect(item.reason.length).toBeGreaterThan(0);
    }
  });

  it("keeps Open Sanger Trace reachable from Tools without Ctrl+Shift+T", () => {
    const item = itemAt("tools", "open-trace");
    expect(isAvailableMenuItem(item)).toBe(true);
    if (!isAvailableMenuItem(item)) return;
    expect(item.action).toBe("tools:trace");
    expect(item.shortcut).toBeUndefined();
  });
});
