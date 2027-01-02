import { describe, expect, it } from "vitest";
import type { EnzymeSetMenuItem } from "../../src/renderer/src/enzyme-set-model";
import {
  NO_DOCUMENT_CAPABILITIES,
  buildMenus,
  isAvailableMenuItem,
  type MenuCapabilities,
  type MenuDefinition,
  type MenuItemDefinition,
} from "../../src/renderer/src/menu-model";

/**
 * The chrome menu surface.
 *
 * The menu tree is split across `menu/*.ts` so a feature slice owns one menu
 * without editing the others. These tests pin what the menu bar shows and what
 * each entry does in the two capability profiles the shell runs in, as explicit
 * expectations: a relabel, a changed accelerator, or a command that quietly
 * becomes available is an edit here, not a regenerated snapshot.
 *
 * The reference surface is the light-mode menu set of the reference product;
 * the names and accelerators are what a reviewer compares against, so they are
 * data in this file rather than an artefact of the current implementation.
 */

/** The reference menu bar: one row per top-level menu, in order. */
const REFERENCE_MENUS: ReadonlyArray<readonly [string, string]> = [
  ["file", "File"],
  ["edit", "Edit"],
  ["view", "View"],
  ["enzymes", "Enzymes"],
  ["features", "Features"],
  ["primers", "Primers"],
  ["actions", "Actions"],
  ["tools", "Tools"],
  ["window", "Window"],
  ["help", "Help"],
];

/**
 * What each menu shows: one line per item, `id | label | shortcut` (`-` for no
 * accelerator). A submenu's items are indented two spaces under it.
 */
const VISIBLE_ITEMS: Readonly<Record<string, readonly string[]>> = {
  file: [
    "new-dna | New DNA or RNA File… | Ctrl+N",
    "new-protein | New Protein File… | Ctrl+Alt+N",
    "new-from-selection | New File from Selection… | Ctrl+Shift+N",
    "open-files | Open Files… | Ctrl+O",
    "import | Import ▸ | -",
    "open-recent | Open Recent File ▸ | -",
    "close-tab | Close Tab | Ctrl+W",
    "close-all-tabs | Close All Tabs | Ctrl+Shift+W",
    "close-all-windows | Close All Windows | -",
    "save | Save | Ctrl+S",
    "save-as | Save As… | Ctrl+Shift+S",
    "save-all | Save All | Ctrl+Alt+S",
    "export | Export ▸ | -",
    "export-selected-dna | Export ▸ Selected DNA… | -",
    "export-selected-protein | Export ▸ Selected Protein… | -",
    "export-history | Export History… | -",
    "batch-convert | Batch Convert File Format… | -",
    "page-setup | Page Setup… | Ctrl+Shift+P",
    "print | Print… | Ctrl+P",
    "exit | Exit | Ctrl+Q",
  ],
  edit: [
    "undo | Undo | Ctrl+Z",
    "redo | Redo | Ctrl+Shift+Z",
    "cut | Cut | Ctrl+X",
    "copy | Copy | Ctrl+C",
    "copy-history | Copy History | -",
    "paste | Paste | Ctrl+V",
    "paste-reverse-complement | Paste Reverse Complement | Ctrl+Shift+V",
    "delete | Delete | -",
    "select-all | Select All | Ctrl+A",
    "select-range | Select Range… | Ctrl+>",
    "invert-selection | Invert Selection | Ctrl+Shift+I",
    "make-uppercase | Make Uppercase | Ctrl+Shift+U",
    "make-lowercase | Make Lowercase | Ctrl+Shift+L",
    "set-dna-color | Set DNA Color… | Ctrl+Shift+K",
    "edit-dna-ends | Edit DNA Ends… | -",
    "find-dna | Find… | Ctrl+F",
    "find-protein | Find Protein Sequence… | -",
    "find-similar | Find Similar DNA Sequences… | -",
    "go-to | Go To… | Ctrl+G",
    "set-topology | Set Topology… | -",
    "preferences | Preferences… | Ctrl+,",
  ],
  view: [
    "view-map | Map | Ctrl+1",
    "view-sequence | Sequence | Ctrl+2",
    "view-enzymes | Enzymes | Ctrl+3",
    "view-features | Features | Ctrl+4",
    "view-primers | Primers | Ctrl+5",
    "view-history | History | Ctrl+6",
    "split-window | Split Window | Ctrl+/",
    "split-window-vertical | Split Window Top and Bottom | -",
    "close-pane | Close Pane | -",
    "multifile-map | Multifile Map | -",
    "font-size | Font Size ▸ | -",
    "appearance | Appearance | -",
    "  appearance-system | System · current | -",
    "  appearance-light | Light | -",
    "  appearance-dark | Dark | -",
    'info-panel | Info Panel | Ctrl+"',
    "focus-region | Focus on Region | Ctrl+Alt+Z",
    "hide-alignments | Hide Alignments | Ctrl+|",
    "reverse-complement | Flip / Reverse Complement | Ctrl+Alt+Left",
    "set-origin | Set Origin… | Ctrl+Alt+0",
  ],
  enzymes: [
    "choose-enzymes | Choose Enzymes… | Ctrl+E",
    "enzyme-set | Use Enzyme Set | -",
    "manage-sets | Manage Enzyme Sets… | -",
    "save-enzyme-set | Save Enzyme Set… | -",
    "export-enzyme-set | Export Enzyme Set… | -",
    "edit-methylation | Edit Methylation… | -",
    "show-all-enzymes | Show All Enzymes | -",
    "custom-enzymes | Add Custom Enzyme… | -",
    "restriction-enzymes | Restriction Enzymes | Ctrl+Shift+E",
    "view-noncutters | View Noncutters | -",
    "highlight-enzyme-site | Highlight Selected Enzyme Site | -",
    "clear-enzyme-site-highlight | Clear Highlighting for Selected Enzyme Site | -",
    "clear-all-enzyme-site-highlights | Clear Highlighting for All Enzyme Sites | -",
    "enzyme-database | Enzyme Database | -",
    "enzymes-preferences | Enzymes Preferences | -",
  ],
  features: [
    "add-feature | Add Feature… | Ctrl+T",
    "edit-feature | Edit Feature… | -",
    "duplicate-feature | Duplicate Feature… | Ctrl+Shift+T",
    "remove-feature | Remove Feature | -",
    "feature-color | Feature Color… | -",
    "add-translation | Add Translation… | -",
    "edit-translation | Edit Translation… | -",
    "remove-translation | Remove Translation | -",
    "show-hide-features | Show or Hide Features ▸ | -",
    "import-features | Import Features… | -",
    "export-features | Export Feature Data… | -",
    "detect-features | Detect Common Features… | -",
    "add-feature-type | Add Feature Type… | -",
    "manage-feature-types | Manage Feature Types… | -",
  ],
  primers: [
    "primer-database | Primer Database… | -",
    "add-primer | Add Primer… | Ctrl+R",
    "edit-primer | Edit Primer… | -",
    "remove-primer | Remove Primer | -",
    "primer-color | Primer Color… | -",
    "hybridization | Hybridization Parameters… | -",
    "show-hide-primers | Show or Hide Primers ▸ | -",
    "import-primers | Import Primers ▸ | -",
    "export-primers | Export Primer Data… | -",
    "primers-preferences | Primers Preferences | -",
  ],
  actions: [
    "insert-fragment | Insert Fragment… | Ctrl+Alt+I",
    "delete-fragment | Delete Restriction Fragment… | -",
    "digest-fragments | Digest into Fragments… | -",
    "linear-ligation | Linear Ligation… | -",
    "pcr | PCR… | Ctrl+D",
    "pcr-overlap | Overlap Extension PCR… | -",
    "mutagenesis | Mutagenesis… | Ctrl+J",
    "gateway | Gateway Cloning | -",
    "  gateway-bp | BP Cloning… | -",
    "  gateway-lr-1 | LR Cloning: One Fragment… | -",
    "  gateway-lr-2 | LR Cloning: Two Fragments… | -",
    "  gateway-lr-3 | LR Cloning: Three Fragments… | -",
    "  gateway-lr-4 | LR Cloning: Four Fragments… | -",
    "  gateway-bp-lr-1 | BP + LR Cloning: One Fragment… | -",
    "  gateway-bp-lr-2 | BP + LR Cloning: Two Fragments… | -",
    "  gateway-bp-lr-3 | BP + LR Cloning: Three Fragments… | -",
    "  gateway-bp-lr-4 | BP + LR Cloning: Four Fragments… | -",
    "  gateway-donor-vectors | Donor Vectors | -",
    "  gateway-destination-vectors | Destination Vectors | -",
    "  gateway-tutorial | Tutorial Video | -",
    "gibson | Gibson Assembly® | -",
    "  gibson-insert-fragment | Insert Fragment… | -",
    "  gibson-insert-multi | Insert Multiple Fragments… | -",
    "  gibson-assemble-multi | Assemble Multiple Fragments… | -",
    "  gibson-tutorial | Tutorial | -",
    "golden-gate | Golden Gate Assembly — Insert Fragment… | -",
    "golden-gate-multi | Golden Gate Assembly — Insert Multiple Fragments… | -",
    "golden-gate-settings | Golden Gate Assembly — Settings… | -",
    "golden-gate-tutorial | Golden Gate Assembly — Tutorial Video | -",
    "in-fusion | In-Fusion Cloning | -",
    "  in-fusion-insert-fragment | Insert Fragment… | -",
    "  in-fusion-insert-multi | Insert Multiple Fragments… | -",
    "nebuilder | NEBuilder HiFi DNA Assembly® | -",
    "  nebuilder-insert-fragment | Insert Fragment… | -",
    "  nebuilder-insert-multi | Insert Multiple Fragments… | -",
    "  nebuilder-assemble-multi | Assemble Multiple Fragments… | -",
    "  nebuilder-tutorial | Tutorial Video | -",
    "ta-gc | TA or GC Cloning | -",
    "  ta-cloning | TA Cloning… | -",
    "  gc-cloning | GC Cloning… | -",
    "  ta-vectors | TA Vectors | -",
    "  gc-vectors | GC Vectors | -",
    "  ta-gc-tutorial | Tutorial Video | -",
    "topo | TOPO Cloning | -",
    "  topo-ta-cloning | TA TOPO Cloning… | -",
    "  topo-blunt-cloning | Blunt TOPO Cloning… | -",
    "  topo-directional-cloning | Directional TOPO Cloning… | -",
    "  topo-tutorial | Tutorial Video | -",
    "circularize | Circularize… | -",
    "single-stranded | Convert to Single-Stranded… | -",
    "anneal-oligos | Anneal Oligos… | -",
    "make-rna | Make RNA… | -",
    "make-protein | Make Protein… | Ctrl+K",
  ],
  tools: [
    "blast-dna | BLAST Selected DNA ▸ | -",
    "open-trace | Open Sanger Trace… | -",
    "contig-view | Contig View… | -",
    "agarose-gel | Simulate Agarose Gel… | Ctrl+Shift+G",
    "fold-rna | Fold RNA Secondary Structure… | -",
    "find-orfs | Find ORFs… | -",
    "codon-usage | Codon Usage… | -",
    "codon-optimisation | Optimise Codons… | -",
    "silent-site | Silent Site Editing… | -",
    "reverse-translate | Reverse Translate… | -",
    "crispr-guides | CRISPR Guide Design… | -",
    "pcr-primers | Design PCR Primers… | -",
    "dna-calculations | Show DNA Calculations… | Ctrl+Shift+M",
    "protein-properties | Show Protein Properties… | -",
    "assemble-contigs | Assemble Contigs… | -",
    "align-two | Align Two Sequences… | -",
    "align-reference | Align to Reference DNA Sequence ▸ | -",
    "design-construct | Design Synthetic Construct… | -",
    "order-construct | Order Construct ▸ | -",
    "letter-codes | Letter Codes | -",
    "genetic-codes | Genetic Codes | -",
  ],
  window: [
    "minimize | Minimize | -",
    "zoom | Zoom | -",
    "previous-tab | Show Previous Tab | -",
    "next-tab | Show Next Tab | -",
    "move-tab | Move Tab to New Window | -",
    "move-all-tabs | Move All Tabs to New Windows | -",
    "merge-windows | Merge All Windows | -",
  ],
  help: [
    "about | About SlapGene | -",
    "third-party-licences | Third-Party Licences… | -",
    "user-guide | User Guide | -",
    "keyboard-shortcuts | Keyboard Shortcuts | -",
    "online-resources | Online Resources | -",
    "search-tips | Search Tips | -",
    "symbols | Symbols and Abbreviations | -",
    "ask | Ask a Question… | -",
    "report-bug | Report a Bug… | -",
    "suggest | Make a Suggestion… | -",
  ],
};

/**
 * The commands the shell can run with no document open. Every other item is
 * still listed and says why it cannot run.
 */
const ENABLED_WITH_NO_DOCUMENT: Readonly<Record<string, readonly string[]>> = {
  file: ["new-dna", "open-files", "import", "batch-convert"],
  edit: ["find-dna", "preferences"],
  view: [
    "view-map",
    "view-sequence",
    "view-enzymes",
    "view-features",
    "view-primers",
    "view-history",
    "appearance-system",
    "appearance-light",
    "appearance-dark",
    "info-panel",
  ],
  enzymes: ["choose-enzymes", "manage-sets", "save-enzyme-set", "restriction-enzymes"],
  features: [],
  primers: ["primer-database"],
  actions: [],
  tools: ["open-trace", "reverse-translate"],
  window: [],
  help: ["about", "third-party-licences"],
};

/**
 * The commands the shell can run with an open DNA document, a selected primer
 * and a split window: the second profile the renderer is driven in.
 */
const ENABLED_WITH_DOCUMENT: Readonly<Record<string, readonly string[]>> = {
  file: [
    "new-dna",
    "new-from-selection",
    "open-files",
    "import",
    "close-tab",
    "close-all-tabs",
    "save",
    "save-as",
    "save-all",
    "export",
    "export-selected-dna",
    "export-history",
    "batch-convert",
  ],
  edit: [
    "undo",
    "redo",
    "cut",
    "copy",
    "copy-history",
    "paste",
    "paste-reverse-complement",
    "delete",
    "select-all",
    "select-range",
    "invert-selection",
    "edit-dna-ends",
    "find-dna",
    "find-protein",
    "find-similar",
    "go-to",
    "set-topology",
    "preferences",
  ],
  view: [
    "view-map",
    "view-sequence",
    "view-enzymes",
    "view-features",
    "view-primers",
    "view-history",
    "split-window",
    "split-window-vertical",
    "close-pane",
    "multifile-map",
    "appearance-system",
    "appearance-light",
    "appearance-dark",
    "info-panel",
    "reverse-complement",
  ],
  enzymes: [
    "choose-enzymes",
    "manage-sets",
    "save-enzyme-set",
    "export-enzyme-set",
    "edit-methylation",
    "show-all-enzymes",
    "restriction-enzymes",
    "view-noncutters",
    "highlight-enzyme-site",
    "clear-enzyme-site-highlight",
    "clear-all-enzyme-site-highlights",
  ],
  features: [
    "add-feature",
    "edit-feature",
    "duplicate-feature",
    "remove-feature",
    "feature-color",
    "add-translation",
    "edit-translation",
    "remove-translation",
    "import-features",
    "export-features",
  ],
  primers: [
    "primer-database",
    "add-primer",
    "edit-primer",
    "remove-primer",
    "primer-color",
    "hybridization",
    "export-primers",
  ],
  actions: [
    "insert-fragment",
    "delete-fragment",
    "digest-fragments",
    "linear-ligation",
    "pcr",
    "pcr-overlap",
    "mutagenesis",
    "gateway-bp",
    "gateway-lr-1",
    "gateway-lr-2",
    "gateway-lr-3",
    "gateway-lr-4",
    "gateway-bp-lr-1",
    "gateway-bp-lr-2",
    "gateway-bp-lr-3",
    "gateway-bp-lr-4",
    "gibson-insert-fragment",
    "gibson-insert-multi",
    "gibson-assemble-multi",
    "golden-gate",
    "golden-gate-multi",
    "golden-gate-settings",
    "in-fusion-insert-fragment",
    "in-fusion-insert-multi",
    "nebuilder-insert-fragment",
    "nebuilder-insert-multi",
    "nebuilder-assemble-multi",
    "ta-cloning",
    "gc-cloning",
    "topo-ta-cloning",
    "topo-blunt-cloning",
    "topo-directional-cloning",
  ],
  tools: [
    "open-trace",
    "contig-view",
    "agarose-gel",
    "fold-rna",
    "find-orfs",
    "codon-usage",
    "codon-optimisation",
    "silent-site",
    "reverse-translate",
    "crispr-guides",
    "pcr-primers",
    "dna-calculations",
    "align-two",
  ],
  window: [],
  help: ["about", "third-party-licences"],
};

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

const PROFILES: ReadonlyArray<readonly [string, MenuCapabilities]> = [
  ["no document", NO_DOCUMENT_CAPABILITIES],
  ["an open DNA document", FULL_CAPABILITIES],
];

/** The two sets a project with a built-in and a saved selection offers. */
const ENZYME_SETS: readonly EnzymeSetMenuItem[] = [
  {
    id: "built-in:type-iis",
    name: "Type IIS",
    count: 96,
    checked: false,
    kind: "built-in",
    actionId: "enzymes:use-set:type-iis",
  },
  {
    id: "user:mine",
    name: "Mine",
    count: 2,
    checked: true,
    kind: "user",
    actionId: "enzymes:use-set:mine",
  },
];

/** What the enzymes menu shows once those two sets exist. */
const USE_ENZYME_SET_ITEMS: readonly string[] = [
  "choose-enzymes | Choose Enzymes… | Ctrl+E",
  "enzyme-set | Use Enzyme Set | -",
  "  use-set-built-in:type-iis | Type IIS (96) | -",
  "  use-set-user:mine | Mine (2) · current | -",
  "manage-sets | Manage Enzyme Sets… | -",
  "save-enzyme-set | Save Enzyme Set… | -",
  "export-enzyme-set | Export Enzyme Set… | -",
  "edit-methylation | Edit Methylation… | -",
  "show-all-enzymes | Show All Enzymes | -",
  "custom-enzymes | Add Custom Enzyme… | -",
  "restriction-enzymes | Restriction Enzymes | Ctrl+Shift+E",
  "view-noncutters | View Noncutters | -",
  "highlight-enzyme-site | Highlight Selected Enzyme Site | -",
  "clear-enzyme-site-highlight | Clear Highlighting for Selected Enzyme Site | -",
  "clear-all-enzyme-site-highlights | Clear Highlighting for All Enzyme Sites | -",
  "enzyme-database | Enzyme Database | -",
  "enzymes-preferences | Enzymes Preferences | -",
];

/** The set entries and enzyme commands that profile can run. */
const ENABLED_ENZYME_SET_ENTRIES: readonly string[] = [
  "choose-enzymes",
  "use-set-built-in:type-iis",
  "use-set-user:mine",
  "manage-sets",
  "save-enzyme-set",
  "export-enzyme-set",
  "edit-methylation",
  "show-all-enzymes",
  "restriction-enzymes",
  "view-noncutters",
  "highlight-enzyme-site",
  "clear-enzyme-site-highlight",
  "clear-all-enzyme-site-highlights",
];

/** The visible line for an item: id, label and accelerator. */
function itemLine(item: MenuItemDefinition, depth: number): string {
  return `${"  ".repeat(depth)}${item.id} | ${item.label} | ${item.shortcut ?? "-"}`;
}

/** Every item a menu shows, in order, with a submenu's items indented. */
function visibleItems(items: readonly MenuItemDefinition[], depth = 0): string[] {
  return items.flatMap((item) => [
    itemLine(item, depth),
    ...("items" in item ? visibleItems(item.items, depth + 1) : []),
  ]);
}

/** The ids of the items a profile can run, submenu items included. */
function enabledItems(items: readonly MenuItemDefinition[]): string[] {
  return items.flatMap((item) => {
    if ("items" in item) return enabledItems(item.items);
    return isAvailableMenuItem(item) ? [item.id] : [];
  });
}

function menusFor(capabilities: MenuCapabilities): readonly MenuDefinition[] {
  return buildMenus(capabilities, []);
}

function visibleByMenu(capabilities: MenuCapabilities): Record<string, readonly string[]> {
  return Object.fromEntries(
    menusFor(capabilities).map((menu) => [menu.id, visibleItems(menu.items)]),
  );
}

function enabledByMenu(capabilities: MenuCapabilities): Record<string, readonly string[]> {
  return Object.fromEntries(
    menusFor(capabilities).map((menu) => [menu.id, enabledItems(menu.items)]),
  );
}

function allItems(items: readonly MenuItemDefinition[]): MenuItemDefinition[] {
  return items.flatMap((item) => [item, ...("items" in item ? allItems(item.items) : [])]);
}

/**
 * One item is either in the enabled matrix the user acts on or it is listed
 * disabled with the reason it cannot run. A submenu carries no command itself.
 */
function assertAvailability(
  profile: string,
  item: MenuItemDefinition,
  enabled: ReadonlySet<string>,
): void {
  if ("items" in item) return;
  if (enabled.has(item.id)) {
    expect(isAvailableMenuItem(item), `${profile}: ${item.id} can run`).toBe(true);
    return;
  }
  expect(isAvailableMenuItem(item), `${profile}: ${item.id} is listed disabled`).toBe(false);
  if (isAvailableMenuItem(item)) return;
  expect(item.reason.trim().length, `${profile}: ${item.id} explains itself`).toBeGreaterThan(0);
}

/** The menu with this id; every expectation below names a menu that exists. */
function menuNamed(menus: readonly MenuDefinition[], menuId: string): MenuDefinition {
  const menu = menus.find((candidate) => candidate.id === menuId);
  if (menu === undefined) throw new Error(`menu ${menuId} is missing from the menu bar`);
  return menu;
}

describe("chrome menu matrix", () => {
  it("keeps the reference menus, with their labels, in order", () => {
    for (const [profile, capabilities] of PROFILES) {
      expect(
        menusFor(capabilities).map((menu) => [menu.id, menu.label]),
        `the ${profile} menu bar`,
      ).toEqual(REFERENCE_MENUS);
    }
  });

  it("keeps every item's label and accelerator in both capability profiles", () => {
    for (const [profile, capabilities] of PROFILES) {
      expect(visibleByMenu(capabilities), `the ${profile} menu surface`).toEqual(VISIBLE_ITEMS);
    }
  });

  it("gives every accelerator one unambiguous item", () => {
    const shortcuts = new Map<string, string>();
    for (const menu of menusFor(FULL_CAPABILITIES)) {
      for (const item of allItems(menu.items)) {
        if (item.shortcut === undefined) continue;
        expect(shortcuts.get(item.shortcut), `${item.shortcut} is assigned twice`).toBeUndefined();
        shortcuts.set(item.shortcut, `${menu.id}/${item.id}`);
      }
    }
    expect(shortcuts.size).toBeGreaterThanOrEqual(30);
  });

  it("enables exactly the commands that need no document", () => {
    expect(enabledByMenu(NO_DOCUMENT_CAPABILITIES)).toEqual(ENABLED_WITH_NO_DOCUMENT);
  });

  it("enables exactly the document commands for an open DNA document with a selection", () => {
    expect(enabledByMenu(FULL_CAPABILITIES)).toEqual(ENABLED_WITH_DOCUMENT);
  });

  it("leaves every other item unavailable with a reason the user can read", () => {
    for (const [profile, capabilities] of PROFILES) {
      const enabled = new Set(Object.values(enabledByMenu(capabilities)).flat());
      const items = menusFor(capabilities).flatMap((menu) => allItems(menu.items));
      for (const item of items) assertAvailability(profile, item, enabled);
    }
  });

  it("renders the Use Enzyme Set submenu from the enzyme sets", () => {
    const enzymes = menuNamed(buildMenus(FULL_CAPABILITIES, ENZYME_SETS), "enzymes");
    const submenu = enzymes.items.find((item) => item.id === "enzyme-set");
    if (submenu === undefined || !("items" in submenu)) {
      throw new Error("the enzymes menu has no Use Enzyme Set submenu");
    }
    expect(visibleItems(enzymes.items)).toEqual(USE_ENZYME_SET_ITEMS);
    // Each saved set is the one entry the user can switch to, labelled with
    // its enzyme count and marking the set the project already uses.
    expect(enabledItems(submenu.items)).toEqual(["use-set-built-in:type-iis", "use-set-user:mine"]);
    expect(enabledItems(enzymes.items)).toEqual(ENABLED_ENZYME_SET_ENTRIES);
  });

  it("renders View ▸ Appearance from the stored preference, not the resolved theme", () => {
    const view = menuNamed(buildMenus(NO_DOCUMENT_CAPABILITIES, [], "dark"), "view");
    const appearance = view.items.find((item) => item.id === "appearance");
    if (appearance === undefined || !("items" in appearance)) {
      throw new Error("the view menu has no Appearance submenu");
    }
    expect(visibleItems(appearance.items)).toEqual([
      "appearance-system | System | -",
      "appearance-light | Light | -",
      "appearance-dark | Dark · current | -",
    ]);
    // The menu is fed the stored value. On a dark OS with Light stored it must
    // mark Light, so the marker can never be the resolved theme.
    const storedLight = menuNamed(buildMenus(NO_DOCUMENT_CAPABILITIES, [], "light"), "view");
    expect(visibleItems(storedLight.items)).toContain("  appearance-light | Light · current | -");

    // Every appearance command works with no document and with one open.
    for (const capabilities of [NO_DOCUMENT_CAPABILITIES, FULL_CAPABILITIES]) {
      expect(enabledItems(menuNamed(buildMenus(capabilities), "view").items)).toEqual(
        expect.arrayContaining(["appearance-system", "appearance-light", "appearance-dark"]),
      );
    }
  });
});
