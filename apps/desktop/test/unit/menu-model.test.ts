import { describe, expect, it } from "vitest";
import {
  MENUS,
  MENU_IDS,
  NO_DOCUMENT_CAPABILITIES,
  VIEW_MENU_ACTIONS,
  buildMenus,
  isAvailableMenuItem,
  viewForMenuAction,
  type AvailableMenuItem,
  type MenuActionId,
  type MenuCapabilities,
  type MenuItemDefinition,
  type UnavailableMenuItem,
} from "../../src/renderer/src/menu-model";
import { VIEW_IDS } from "../../src/renderer/src/shell-state";
import { assertDefined } from "./helpers/assertions";

/** The menu with this id, which every menu assertion needs to exist. */
function findMenu(menuId: string): readonly MenuItemDefinition[] {
  const menu = MENUS.find((candidate) => candidate.id === menuId);
  return assertDefined(menu, `menu ${menuId}`).items;
}

function findMenuItem(items: readonly MenuItemDefinition[], itemId: string): MenuItemDefinition {
  return assertDefined(
    items.find((item) => item.id === itemId),
    `menu item ${itemId}`,
  );
}

/** An item the shell can perform today. */
function availableItem(items: readonly MenuItemDefinition[], itemId: string): AvailableMenuItem {
  const item = findMenuItem(items, itemId);
  expect(isAvailableMenuItem(item)).toBe(true);
  if (!isAvailableMenuItem(item)) throw new Error(`menu item ${itemId} should be available`);
  return item;
}

/** An item that is shown with the slice that will supply it. */
function itemWithReason(items: readonly MenuItemDefinition[], itemId: string): UnavailableMenuItem {
  const item = findMenuItem(items, itemId);
  expect(isAvailableMenuItem(item)).toBe(false);
  if (!("reason" in item)) throw new Error(`menu item ${itemId} should carry a reason`);
  return item;
}

const FULL_CAPABILITIES: MenuCapabilities = {
  documentOpen: true,
  canUndo: true,
  canRedo: true,
  canSave: true,
  canSaveAs: true,
  canSaveAll: true,
  canClose: true,
  hasSelection: true,
  hasPrimerSelection: false,
  split: false,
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

const EMPTY_CAPABILITIES: MenuCapabilities = {
  documentOpen: false,
  canUndo: false,
  canRedo: false,
  canSave: false,
  canSaveAs: false,
  canSaveAll: false,
  canClose: false,
  hasSelection: false,
  hasPrimerSelection: false,
  split: false,
  dnaDocumentOpen: false,
  proteinDocumentOpen: false,
  primerSelected: false,
  featureSelected: false,
  translationSelected: false,
  enzymeSiteSelected: false,
  enzymeSiteHighlighted: false,
  enzymeHidden: false,
  enzymeSelection: false,
};

const SPLIT_CAPABILITIES: MenuCapabilities = {
  ...FULL_CAPABILITIES,
  split: true,
};

const CAPABILITY_KEYS: readonly (keyof MenuCapabilities)[] = [
  "documentOpen",
  "canUndo",
  "canRedo",
  "canSave",
  "canSaveAs",
  "canSaveAll",
  "canClose",
  "hasSelection",
  "hasPrimerSelection",
  "split",
  "dnaDocumentOpen",
  "proteinDocumentOpen",
  "primerSelected",
  "featureSelected",
  "translationSelected",
];

/**
 * The matrix snapshot samples the all-false and all-true profiles, which cannot
 * distinguish one predicate from another. These profiles turn each capability
 * on alone, plus the two conjunctions the menu uses, so the signature of an
 * item moves when its predicate is replaced instead of hiding behind a profile
 * where every capability agrees.
 */
const GATE_PROFILES: ReadonlyArray<readonly [string, MenuCapabilities]> = [
  ["no capabilities", NO_DOCUMENT_CAPABILITIES],
  ...CAPABILITY_KEYS.map(
    (key) => [`${key} only`, { ...NO_DOCUMENT_CAPABILITIES, [key]: true }] as const,
  ),
  [
    "DNA document with a selected primer",
    {
      ...NO_DOCUMENT_CAPABILITIES,
      dnaDocumentOpen: true,
      proteinDocumentOpen: false,
      primerSelected: true,
      featureSelected: true,
    },
  ],
  [
    "open clean document",
    {
      ...NO_DOCUMENT_CAPABILITIES,
      documentOpen: true,
      canClose: true,
      canSaveAs: true,
    },
  ],
  [
    "save-as and selection",
    {
      ...NO_DOCUMENT_CAPABILITIES,
      documentOpen: true,
      canSaveAs: true,
      hasSelection: true,
    },
  ],
];

function availableSignature(capabilities: MenuCapabilities): string {
  // Submenu children are commands too, so the capability matrix follows them;
  // otherwise moving a command into the Gibson submenu would silently drop its
  // gate from this test.
  const collect = (menuId: string, items: readonly MenuItemDefinition[]): string[] =>
    items.flatMap((item) =>
      "items" in item
        ? collect(menuId, item.items)
        : isAvailableMenuItem(item)
          ? [`${menuId}/${item.id}`]
          : [],
    );
  return buildMenus(capabilities)
    .flatMap((menu) => collect(menu.id, menu.items))
    .join(", ");
}

function unavailableReason(capabilities: MenuCapabilities, menuId: string, itemId: string): string {
  const menu = buildMenus(capabilities).find((candidate) => candidate.id === menuId);
  expect(menu, menuId).toBeDefined();
  const item = menu?.items.find((candidate) => candidate.id === itemId);
  expect(item, `${menuId}/${itemId}`).toBeDefined();
  if (item === undefined || !("reason" in item)) {
    throw new Error(`${menuId}/${itemId} is expected to be unavailable`);
  }
  return item.reason;
}

/**
 * Every runnable command, submenu children included: the menu bar dispatches a
 * nested item exactly like a top-level one, so a command moved into a submenu
 * must still count here.
 */
function availableActions(menus = MENUS): MenuActionId[] {
  return menus.flatMap((menu) => runnable(menu.items));
}

function runnable(items: readonly MenuItemDefinition[]): MenuActionId[] {
  return items.flatMap((item) =>
    "items" in item ? runnable(item.items) : isAvailableMenuItem(item) ? [item.action] : [],
  );
}

describe("chrome menu model", () => {
  it("keeps the reference ten-menu order", () => {
    expect(MENUS.map((menu) => menu.id)).toEqual([...MENU_IDS]);
    expect(MENUS.map((menu) => menu.label)).toEqual([
      "File",
      "Edit",
      "View",
      "Enzymes",
      "Features",
      "Primers",
      "Actions",
      "Tools",
      "Window",
      "Help",
    ]);
  });

  it("keeps every command behind the same capability predicate", () => {
    expect(
      Object.fromEntries(
        GATE_PROFILES.map(([name, capabilities]) => [name, availableSignature(capabilities)]),
      ),
    ).toMatchSnapshot();
  });

  it("keeps the capability-dependent unavailable reasons", () => {
    expect(
      unavailableReason({ ...NO_DOCUMENT_CAPABILITIES, documentOpen: true }, "file", "save"),
    ).toBe("No unsaved changes");
    expect(
      unavailableReason(
        {
          ...NO_DOCUMENT_CAPABILITIES,
          documentOpen: true,
          primerSelected: true,
        },
        "primers",
        "edit-primer",
      ),
    ).toBe("Open a DNA document first");
  });

  it("gates selected-region export on the molecule and the selection", () => {
    const dna = {
      ...NO_DOCUMENT_CAPABILITIES,
      documentOpen: true,
      canSaveAs: true,
      hasSelection: true,
    };
    const dnaMenus = buildMenus(dna);
    expect(availableActions(dnaMenus)).toContain("file:export-selected-dna");
    expect(availableActions(dnaMenus)).not.toContain("file:export-selected-protein");
    expect(unavailableReason(dna, "file", "export-selected-protein")).toBe(
      "Export Selected Protein is not available for a DNA or RNA document",
    );
    expect(unavailableReason({ ...dna, hasSelection: false }, "file", "export-selected-dna")).toBe(
      "Select a range in the DNA document first",
    );

    const protein = {
      ...NO_DOCUMENT_CAPABILITIES,
      documentOpen: true,
      canSaveAs: true,
      hasSelection: true,
      proteinDocumentOpen: true,
    };
    const proteinMenus = buildMenus(protein);
    expect(availableActions(proteinMenus)).toContain("file:export-selected-protein");
    expect(availableActions(proteinMenus)).not.toContain("file:export-selected-dna");
    expect(unavailableReason(protein, "file", "export-selected-dna")).toBe(
      "Export Selected DNA is not available for a protein document",
    );
    expect(
      unavailableReason({ ...protein, hasSelection: false }, "file", "export-selected-protein"),
    ).toBe("Select a range in the protein document first");

    // A gel tab is saveable and the shell keeps the last molecule selection,
    // but there is no active molecule document to export a region from.
    const saveableGel = {
      ...NO_DOCUMENT_CAPABILITIES,
      canSaveAs: true,
      hasSelection: true,
    };
    const gelMenus = buildMenus(saveableGel);
    expect(availableActions(gelMenus)).not.toContain("file:export-selected-dna");
    expect(availableActions(gelMenus)).not.toContain("file:export-selected-protein");
    expect(unavailableReason(saveableGel, "file", "export-selected-dna")).toBe(
      "Open a document first",
    );
  });

  it("keeps menu and item ids unique", () => {
    for (const capabilities of [NO_DOCUMENT_CAPABILITIES, FULL_CAPABILITIES]) {
      const menus = buildMenus(capabilities);
      expect(new Set(menus.map((menu) => menu.id)).size).toBe(menus.length);
      for (const menu of menus) {
        const itemIds = menu.items.map((item) => item.id);
        expect(new Set(itemIds).size, `${menu.label} item ids`).toBe(itemIds.length);
        expect(itemIds.length, `${menu.label} is a real dropdown shell`).toBeGreaterThanOrEqual(7);
      }
    }
  });

  it("labels every unavailable command with a reason instead of faking it", () => {
    for (const capabilities of [NO_DOCUMENT_CAPABILITIES, FULL_CAPABILITIES]) {
      for (const menu of buildMenus(capabilities)) {
        for (const item of menu.items) {
          if (!isAvailableMenuItem(item) && "reason" in item) {
            expect(item.reason.length, `${menu.label} > ${item.label} reason`).toBeGreaterThan(20);
            expect(item.label).not.toMatch(/unavailable/i);
          }
        }
      }
    }
  });

  it("exposes only document-independent commands when no document is open", () => {
    const actions = availableActions(buildMenus(EMPTY_CAPABILITIES));
    expect([...new Set(actions)].sort()).toEqual(
      [
        "file:new-dna",
        "file:open",
        "file:import",
        "file:batch-convert",
        "view:map",
        "view:sequence",
        "view:enzymes",
        "view:features",
        "view:primers",
        "view:history",
        "appearance:system",
        "appearance:light",
        "appearance:dark",
        "info:toggle",
        "primers:database",
        "edit:find",
        "edit:preferences",
        "enzymes:choose",
        "enzymes:manage-sets",
        "enzymes:save-set",
        "tools:trace",
        "tools:reverse-translate",
        "help:about",
        "help:licences",
      ].sort(),
    );
  });

  it("exposes the real document commands when a document is open", () => {
    const actions = availableActions(buildMenus(FULL_CAPABILITIES));
    for (const action of [
      "file:open",
      "file:save",
      "file:save-as",
      "file:export",
      "file:close",
      "edit:undo",
      "edit:redo",
      "edit:select-all",
      "edit:delete",
      "edit:dna-ends",
      "edit:find-protein",
      "edit:find-similar",
      "view:map",
      "view:sequence",
      "view:enzymes",
      "view:history",
      "info:toggle",
      "enzymes:digest",
      "enzymes:methylation",
    ] as const) {
      expect(actions, action).toContain(action);
    }
    // The View menu and Enzymes ▸ Restriction Enzymes both reach the same view.
    expect(new Set(actions.filter((action) => action.startsWith("view:")))).toEqual(
      new Set([
        "view:map",
        "view:sequence",
        "view:enzymes",
        "view:features",
        "view:primers",
        "view:history",
      ]),
    );
    expect(actions.filter((action) => action === "info:toggle")).toHaveLength(1);
  });

  it("keeps Edit commands unavailable until their prerequisite exists", () => {
    const openButClean = buildMenus({
      ...EMPTY_CAPABILITIES,
      documentOpen: true,
      canClose: true,
      canSaveAs: true,
    });
    const actions = availableActions(openButClean);
    expect(actions).not.toContain("edit:undo");
    expect(actions).not.toContain("edit:redo");
    expect(actions).not.toContain("edit:delete");
    expect(actions).not.toContain("file:save");
    expect(actions).toContain("file:save-as");
    expect(actions).toContain("file:close");
    expect(actions).toContain("edit:select-all");
  });

  it("opens the protein and similar Find modes from Edit with the right gate", () => {
    const entry = (capabilities: MenuCapabilities, id: string) =>
      buildMenus(capabilities)
        .find((menu) => menu.id === "edit")
        ?.items.find((candidate) => candidate.id === id);

    expect(unavailableReason(EMPTY_CAPABILITIES, "edit", "find-protein")).toBe(
      "Open a document first",
    );
    expect(unavailableReason(EMPTY_CAPABILITIES, "edit", "find-similar")).toBe(
      "Open a DNA document first",
    );

    const dna = entry(FULL_CAPABILITIES, "find-protein");
    expect(dna !== undefined && isAvailableMenuItem(dna)).toBe(true);
    if (dna !== undefined && isAvailableMenuItem(dna)) {
      expect(dna.action).toBe("edit:find-protein");
      expect(dna.label).toBe("Find Protein Sequence…");
    }
    const similar = entry(FULL_CAPABILITIES, "find-similar");
    expect(similar !== undefined && isAvailableMenuItem(similar)).toBe(true);
    if (similar !== undefined && isAvailableMenuItem(similar)) {
      expect(similar.action).toBe("edit:find-similar");
      expect(similar.label).toBe("Find Similar DNA Sequences…");
    }

    // Translated search is fine on a protein document; similar DNA is not.
    const withoutDna = entry({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }, "find-protein");
    expect(withoutDna !== undefined && isAvailableMenuItem(withoutDna)).toBe(true);
    expect(
      unavailableReason({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }, "edit", "find-similar"),
    ).toBe("Open a DNA document first");
  });

  it("enables Edit DNA Ends only for a DNA document and names the gap otherwise", () => {
    const item = (capabilities: MenuCapabilities) =>
      buildMenus(capabilities)
        .find((menu) => menu.id === "edit")
        ?.items.find((candidate) => candidate.id === "edit-dna-ends");

    const dna = item(FULL_CAPABILITIES);
    expect(dna !== undefined && isAvailableMenuItem(dna)).toBe(true);
    if (dna !== undefined && isAvailableMenuItem(dna)) {
      expect(dna.label).toBe("Edit DNA Ends…");
      expect(dna.action).toBe("edit:dna-ends");
      expect(dna.shortcut).toBeUndefined();
    }
    expect(
      unavailableReason({ ...EMPTY_CAPABILITIES, documentOpen: true }, "edit", "edit-dna-ends"),
    ).toBe("Open a DNA document first");
  });

  it("offers New DNA or RNA with no document and New from Selection only with a range", () => {
    const closed = findMenu("file");
    const newDna = availableItem(closed, "new-dna");
    expect(newDna.action).toBe("file:new-dna");
    expect(newDna.shortcut).toBe("Ctrl+N");
    expect(itemWithReason(closed, "new-from-selection").reason).toBe("Open a document first");

    const documentOpenNoSelection = buildMenus({
      ...FULL_CAPABILITIES,
      hasSelection: false,
    });
    const withoutRange = availableActions(documentOpenNoSelection);
    expect(withoutRange).not.toContain("file:new-from-selection");
    expect(
      itemWithReason(
        assertDefined(
          documentOpenNoSelection.find((menu) => menu.id === "file"),
          "file menu",
        ).items,
        "new-from-selection",
      ).reason,
    ).toBe("Select a range in the Sequence view first");

    expect(availableActions(buildMenus(FULL_CAPABILITIES))).toContain("file:new-from-selection");

    // A protein document has no create path in this slice.
    expect(itemWithReason(closed, "new-protein").reason).toContain("protein");
  });

  it("offers RNA folding only while a document is open", () => {
    expect(availableActions(buildMenus(EMPTY_CAPABILITIES))).not.toContain("tools:rna-fold");
    expect(availableActions(buildMenus(FULL_CAPABILITIES))).toContain("tools:rna-fold");
  });

  it("offers DNA calculations to any open document and keeps Ctrl+Shift+M", () => {
    expect(availableActions(buildMenus(EMPTY_CAPABILITIES))).not.toContain(
      "tools:dna-calculations",
    );
    // Any document, not only DNA: a protein document opens the dialog so it can
    // refuse the molecule by name.
    const nonDna = availableActions(buildMenus({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }));
    expect(nonDna).toContain("tools:dna-calculations");
    const tools = buildMenus(FULL_CAPABILITIES).find((menu) => menu.id === "tools");
    const item = tools?.items.find((entry) => entry.id === "dna-calculations");
    expect(item?.shortcut).toBe("Ctrl+Shift+M");
    expect(availableActions(buildMenus(FULL_CAPABILITIES))).toContain("tools:dna-calculations");
  });

  it("offers Set Topology only while a DNA document is open", () => {
    for (const capabilities of [
      NO_DOCUMENT_CAPABILITIES,
      { ...FULL_CAPABILITIES, dnaDocumentOpen: false },
    ]) {
      expect(availableActions(buildMenus(capabilities))).not.toContain("edit:set-topology");
      const edit = buildMenus(capabilities).find((menu) => menu.id === "edit");
      const item = edit?.items.find((entry) => entry.id === "set-topology");
      expect(item, "edit/set-topology").toBeDefined();
      expect(item !== undefined && isAvailableMenuItem(item)).toBe(false);
      if (item !== undefined && "reason" in item) {
        expect(item.reason).toBe("Open a DNA document first");
      }
    }

    const edit = buildMenus(FULL_CAPABILITIES).find((menu) => menu.id === "edit");
    const item = edit?.items.find((entry) => entry.id === "set-topology");
    expect(item !== undefined && isAvailableMenuItem(item)).toBe(true);
    if (item !== undefined && isAvailableMenuItem(item)) {
      expect(item.label).toBe("Set Topology…");
      expect(item.action).toBe("edit:set-topology");
    }
  });

  it("offers Flip / Reverse Complement only while a DNA document is open", () => {
    for (const capabilities of [
      NO_DOCUMENT_CAPABILITIES,
      { ...FULL_CAPABILITIES, dnaDocumentOpen: false },
    ]) {
      expect(availableActions(buildMenus(capabilities))).not.toContain("edit:flip");
      const view = buildMenus(capabilities).find((menu) => menu.id === "view");
      const item = view?.items.find((entry) => entry.id === "reverse-complement");
      expect(item, "view/reverse-complement").toBeDefined();
      expect(item !== undefined && isAvailableMenuItem(item)).toBe(false);
      if (item !== undefined && "reason" in item) {
        expect(item.reason).toBe("Open a DNA document first");
      }
    }

    const view = buildMenus(FULL_CAPABILITIES).find((menu) => menu.id === "view");
    const item = view?.items.find((entry) => entry.id === "reverse-complement");
    expect(item !== undefined && isAvailableMenuItem(item)).toBe(true);
    if (item !== undefined && isAvailableMenuItem(item)) {
      expect(item.label).toBe("Flip / Reverse Complement");
      expect(item.action).toBe("edit:flip");
      expect(item.shortcut).toBe("Ctrl+Alt+Left");
    }
  });

  it("offers the contig view only while a DNA document is open", () => {
    expect(availableActions(buildMenus(EMPTY_CAPABILITIES))).not.toContain("tools:contig");
    const nonDna = availableActions(buildMenus({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }));
    expect(nonDna).not.toContain("tools:contig");
    expect(availableActions(buildMenus(FULL_CAPABILITIES))).toContain("tools:contig");
  });

  it("offers Align Two Sequences while a DNA or protein document is open", () => {
    expect(availableActions(buildMenus(EMPTY_CAPABILITIES))).not.toContain("tools:align-two");
    const dnaOnly = availableActions(buildMenus({ ...EMPTY_CAPABILITIES, dnaDocumentOpen: true }));
    expect(dnaOnly).toContain("tools:align-two");
    const proteinOnly = availableActions(
      buildMenus({ ...EMPTY_CAPABILITIES, proteinDocumentOpen: true }),
    );
    expect(proteinOnly).toContain("tools:align-two");
    // Features are molecule-independent: an RNA document opens that command,
    // but not pairwise alignment.
    const rna = availableActions(buildMenus({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }));
    expect(rna).not.toContain("tools:align-two");
    expect(availableActions(buildMenus(FULL_CAPABILITIES))).toContain("tools:align-two");
  });

  it("offers ORF finding only while a DNA document is open", () => {
    expect(availableActions(buildMenus(EMPTY_CAPABILITIES))).not.toContain("tools:find-orfs");
    const nonDna = availableActions(buildMenus({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }));
    expect(nonDna).not.toContain("tools:find-orfs");
    expect(availableActions(buildMenus(FULL_CAPABILITIES))).toContain("tools:find-orfs");
  });

  it("offers CRISPR guide design only while a DNA document is open", () => {
    expect(availableActions(buildMenus(EMPTY_CAPABILITIES))).not.toContain("tools:crispr-guides");
    const nonDna = availableActions(buildMenus({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }));
    expect(nonDna).not.toContain("tools:crispr-guides");
    expect(availableActions(buildMenus(FULL_CAPABILITIES))).toContain("tools:crispr-guides");
  });

  it("offers PCR primer design only while a DNA document is open", () => {
    expect(availableActions(buildMenus(EMPTY_CAPABILITIES))).not.toContain("tools:pcr-primers");
    const nonDna = availableActions(buildMenus({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }));
    expect(nonDna).not.toContain("tools:pcr-primers");
    expect(availableActions(buildMenus(FULL_CAPABILITIES))).toContain("tools:pcr-primers");
  });

  it("offers PCR and overlap extension only while a DNA document is open", () => {
    const closed = availableActions(buildMenus(EMPTY_CAPABILITIES));
    expect(closed).not.toContain("actions:pcr");
    expect(closed).not.toContain("actions:pcr-overlap");

    const nonDna = availableActions(buildMenus({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }));
    expect(nonDna).not.toContain("actions:pcr");
    expect(nonDna).not.toContain("actions:pcr-overlap");

    const actions = availableActions(buildMenus(FULL_CAPABILITIES));
    expect(actions).toContain("actions:pcr");
    expect(actions).toContain("actions:pcr-overlap");

    const menu = assertDefined(
      buildMenus(FULL_CAPABILITIES).find((entry) => entry.id === "actions"),
      "actions menu",
    );
    const pcr = availableItem(menu.items, "pcr");
    expect(pcr.label).toBe("PCR…");
    expect(pcr.shortcut).toBe("Ctrl+D");
    expect(pcr.action).toBe("actions:pcr");
    const overlap = availableItem(menu.items, "pcr-overlap");
    expect(overlap.label).toBe("Overlap Extension PCR…");
    expect(overlap.action).toBe("actions:pcr-overlap");

    // Gateway Cloning is its own submenu of nine commands plus unavailable
    // library/tutorial entries.
    const gateway = findMenuItem(menu.items, "gateway");
    expect("items" in gateway).toBe(true);
    if (!("items" in gateway)) throw new Error("gateway should be a submenu");
    const gatewayCommands = gateway.items.filter((item) => isAvailableMenuItem(item));
    expect(gatewayCommands.map((item) => item.action)).toEqual([
      "actions:gateway-bp",
      "actions:gateway-lr-1",
      "actions:gateway-lr-2",
      "actions:gateway-lr-3",
      "actions:gateway-lr-4",
      "actions:gateway-bp-lr-1",
      "actions:gateway-bp-lr-2",
      "actions:gateway-bp-lr-3",
      "actions:gateway-bp-lr-4",
    ]);
    expect(isAvailableMenuItem(findMenuItem(gateway.items, "gateway-donor-vectors"))).toBe(false);
    expect(isAvailableMenuItem(findMenuItem(gateway.items, "gateway-destination-vectors"))).toBe(
      false,
    );
    expect(isAvailableMenuItem(findMenuItem(gateway.items, "gateway-tutorial"))).toBe(false);
  });

  it("offers mutagenesis only while a DNA document is open", () => {
    const closed = availableActions(buildMenus(EMPTY_CAPABILITIES));
    expect(closed).not.toContain("actions:mutagenesis");

    const nonDna = availableActions(buildMenus({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }));
    expect(nonDna).not.toContain("actions:mutagenesis");

    expect(availableActions(buildMenus(FULL_CAPABILITIES))).toContain("actions:mutagenesis");
    const menu = buildMenus(FULL_CAPABILITIES).find((entry) => entry.id === "actions");
    const mutagenesis = menu?.items.find((item) => item.id === "mutagenesis");
    expect(mutagenesis !== undefined && isAvailableMenuItem(mutagenesis)).toBe(true);
    if (mutagenesis !== undefined && isAvailableMenuItem(mutagenesis)) {
      expect(mutagenesis.label).toBe("Mutagenesis…");
      expect(mutagenesis.shortcut).toBe("Ctrl+J");
      expect(mutagenesis.action).toBe("actions:mutagenesis");
    }
  });

  it("enables Add Primer with a DNA document and the row commands only with a selected primer", () => {
    const closed = availableActions(buildMenus(EMPTY_CAPABILITIES));
    for (const action of [
      "primers:add",
      "primers:edit",
      "primers:remove",
      "primers:color",
      "primers:hybridization",
    ] as const) {
      expect(closed, action).not.toContain(action);
    }

    // A DNA document with no primer row: Add and the document-wide parameters
    // are available, the row commands are not.
    const noRow = availableActions(buildMenus({ ...FULL_CAPABILITIES, primerSelected: false }));
    expect(noRow).toContain("primers:add");
    expect(noRow).toContain("primers:hybridization");
    for (const action of ["primers:edit", "primers:remove", "primers:color"] as const) {
      expect(noRow, action).not.toContain(action);
    }

    // An RNA document cannot bind a DNA primer, even with a row selected. The
    // order export reads whatever primer records the open document carries.
    const rna = availableActions(buildMenus({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }));
    expect(rna.filter((action) => action.startsWith("primers:"))).toEqual([
      "primers:database",
      "primers:export",
    ]);

    const full = availableActions(buildMenus(FULL_CAPABILITIES));
    for (const action of [
      "primers:add",
      "primers:edit",
      "primers:remove",
      "primers:color",
      "primers:hybridization",
    ] as const) {
      expect(full, action).toContain(action);
    }
  });

  it("explains the missing primer selection instead of only greying the item", () => {
    const menus = buildMenus({ ...FULL_CAPABILITIES, primerSelected: false });
    const primers = menus.find((menu) => menu.id === "primers");
    expect(primers).toBeDefined();
    for (const id of ["edit-primer", "remove-primer", "primer-color"]) {
      const item = primers?.items.find((entry) => entry.id === id);
      expect(item, id).toBeDefined();
      if (item === undefined || !("reason" in item)) continue;
      expect(item.reason).toBe("Select a primer row in the Primers table first");
    }
    const add = primers?.items.find((entry) => entry.id === "add-primer");
    expect(add?.shortcut).toBe("Ctrl+R");
  });

  it("enables Add Feature with an open document and the row commands only with a selected feature", () => {
    const closed = availableActions(buildMenus(EMPTY_CAPABILITIES));
    for (const action of [
      "features:add",
      "features:edit",
      "features:remove",
      "features:color",
    ] as const) {
      expect(closed, action).not.toContain(action);
    }

    // An open document with no feature row: Add is available, the row commands are not.
    const noRow = availableActions(buildMenus({ ...FULL_CAPABILITIES, featureSelected: false }));
    expect(noRow).toContain("features:add");
    for (const action of ["features:edit", "features:remove", "features:color"] as const) {
      expect(noRow, action).not.toContain(action);
    }

    // Features are a molecule-independent core record, so an RNA document still
    // accepts Add; only the primer commands require DNA.
    const rna = availableActions(buildMenus({ ...FULL_CAPABILITIES, dnaDocumentOpen: false }));
    expect(rna).toContain("features:add");
    expect(rna).toContain("features:edit");

    const full = availableActions(buildMenus(FULL_CAPABILITIES));
    for (const action of [
      "features:add",
      "features:edit",
      "features:remove",
      "features:color",
    ] as const) {
      expect(full, action).toContain(action);
    }
  });

  it("explains the missing feature selection instead of only greying the item", () => {
    const menus = buildMenus({ ...FULL_CAPABILITIES, featureSelected: false });
    const features = menus.find((menu) => menu.id === "features");
    expect(features).toBeDefined();
    for (const id of ["edit-feature", "remove-feature", "feature-color"]) {
      const item = features?.items.find((entry) => entry.id === id);
      expect(item, id).toBeDefined();
      if (item === undefined || !("reason" in item)) continue;
      expect(item.reason).toBe("Select a feature row in the Features table first");
    }
    const add = features?.items.find((entry) => entry.id === "add-feature");
    expect(add?.shortcut).toBe("Ctrl+T");
  });

  it("enables Add Translation with an open document and edit/remove only with a selected translation", () => {
    const closed = availableActions(buildMenus(EMPTY_CAPABILITIES));
    for (const action of [
      "features:add-translation",
      "features:edit-translation",
      "features:remove-translation",
    ] as const) {
      expect(closed, action).not.toContain(action);
    }

    const noRow = availableActions(
      buildMenus({ ...FULL_CAPABILITIES, translationSelected: false }),
    );
    expect(noRow).toContain("features:add-translation");
    for (const action of ["features:edit-translation", "features:remove-translation"] as const) {
      expect(noRow, action).not.toContain(action);
    }

    const full = availableActions(buildMenus(FULL_CAPABILITIES));
    for (const action of [
      "features:add-translation",
      "features:edit-translation",
      "features:remove-translation",
    ] as const) {
      expect(full, action).toContain(action);
    }
  });

  it("exposes the documented split and multifile commands only with an open document", () => {
    const closed = availableActions(buildMenus(EMPTY_CAPABILITIES));
    expect(closed.filter((action) => action.startsWith("layout:"))).toEqual([]);

    const open = availableActions(buildMenus(FULL_CAPABILITIES));
    expect(open).toContain("layout:split-side-by-side");
    expect(open).toContain("layout:split-top-and-bottom");
    expect(open).toContain("layout:multifile");
    expect(open).not.toContain("layout:close-pane");

    const split = availableActions(buildMenus(SPLIT_CAPABILITIES));
    expect(split).toContain("layout:close-pane");
  });

  it("maps every implemented view action back to a real view id", () => {
    for (const view of VIEW_IDS) {
      const action: MenuActionId = `view:${view}`;
      expect(viewForMenuAction(action)).toBe(view);
    }
    expect(viewForMenuAction("info:toggle")).toBeNull();
    expect(viewForMenuAction("file:open")).toBeNull();
    expect(new Set(VIEW_MENU_ACTIONS).size).toBe(VIEW_IDS.length);
  });

  it("keeps unavailable slice work visible for enzyme, feature and primer slices", () => {
    for (const menu of MENUS.filter((candidate) => candidate.id !== "view")) {
      expect(
        menu.items.some((item) => !isAvailableMenuItem(item)),
        menu.label,
      ).toBe(true);
    }

    const view = findMenu("view");
    // Both views work, so the menu tells the truth even in the empty shell.
    for (const viewId of ["view-features", "view-primers"] as const) {
      const item = availableItem(view, viewId);
      expect(item.action).toBe(`view:${item.id.slice("view-".length)}`);
    }
    expect(availableItem(view, "view-enzymes").action).toBe("view:enzymes");
    // With no document the flip is gated, and the reason names the missing DNA
    // document rather than a slice.
    expect(itemWithReason(view, "reverse-complement").reason).toBe("Open a DNA document first");
  });
});
