import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import { forceExit } from "./force-exit";

/**
 * Surface chrome E2E: one chrome, routed gestures, one enzyme selection.
 *
 * The whole flow runs against the real Electron renderer, the real core
 * authority and the pinned OVE fork. The committed pUC19 GenBank fixture is
 * copied into a temporary workspace, and the second document is written there,
 * so no shipped fixture is modified.
 *
 * What must hold:
 * - a document pane contains no OVE toolbar, rail, menu bar or status bar;
 * - a feature or primer edit gesture opens the shell's own dialog with the
 *   clicked annotation loaded, and a joined or circular-wrap feature opens its
 *   segment rows with the live OVE preview;
 * - the session's enzyme selection is the only source of the map's cut labels,
 *   through a change, a tab switch, an incremental open and a closed-document
 *   reopen;
 * - the map's background context menu keeps only the shell commands that exist
 *   (Select All, and the add commands when a range survives the click).
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const JOINED_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/joined_features.embl",
);
/** Occurs once on pUC19's top strand at the origin. */
const ORIGIN_PRIMER = "TCGCGCGTTTCGGTGATGAC";
const SECOND_DOCUMENT = "GATTACAGATTACAGATTACAGATTACAGATTACAGATTACAGATTACAC";

const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly puc19: string;
  readonly joined: string;
  readonly second: string;
}

function genbank(name: string, residues: string): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     linear SYN 14-NOV-2026`,
    "DEFINITION  Surface chrome probe.",
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    surface-chrome.",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "FEATURES             Location/Qualifiers",
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-surface-chrome-"));
  const puc19 = path.join(root, "pUC19.gb");
  const joined = path.join(root, "joined_features.embl");
  const second = path.join(root, "second.gb");
  copyFileSync(PUC19_FIXTURE, puc19);
  copyFileSync(JOINED_FIXTURE, joined);
  writeFileSync(second, genbank("SECOND", SECOND_DOCUMENT));
  return { root, userDataDir: path.join(root, "user-data"), puc19, joined, second };
}

function launchEnvironment(workspace: Workspace): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = "surface-chrome-e2e";
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = workspace.userDataDir;
  return environment;
}

async function launch(workspace: Workspace): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
}> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  return { app, page };
}

async function setNextOpenPath(app: ElectronApplication, next: string): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, next);
}

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function saveActiveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await app.evaluate((_electron, savePath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextSavePath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextSavePath(savePath);
  }, target);
  await (await chooseMenuItem(page, "File", /^Save As/)).click();
  await expect.poll(() => existsSync(target)).toBe(true);
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  const entry = page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item });
  await expect(entry).toHaveAttribute("data-availability", "available");
  return entry;
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

function mapLabels(page: Page): Locator {
  return page.locator('.ove-surface--active[data-panel="map"] text.veCircularViewCutsite');
}

async function labelTexts(labels: Locator): Promise<readonly string[]> {
  const texts = (await labels.allTextContents()).map((text) => text.trim()).filter(Boolean);
  return [...texts].sort();
}

/** Choose an exact enzyme set through the real picker. */
async function chooseEnzymes(page: Page, names: readonly string[]): Promise<void> {
  const entry = await chooseMenuItem(page, "Enzymes", /^Choose Enzymes/);
  await entry.click();
  const picker = page.getByTestId("enzyme-picker-dialog");
  await expect(picker).toBeVisible();
  await picker.getByTestId("enzyme-picker-select-none").click();
  const search = picker.getByTestId("enzyme-picker-search");
  for (const name of names) {
    await search.fill(name);
    // The search matches name or recognition sequence, so `EcoRI` also lists
    // `EcoRII`; the checkbox is chosen by its exact `Name (SITE)` label.
    const choice = picker.getByRole("checkbox", {
      name: new RegExp(`^${name} \\(`),
    });
    await expect(choice).toHaveCount(1);
    await choice.check();
  }
  await search.fill("");
  await expect(picker.getByTestId("enzyme-picker-count")).toContainText(
    `${String(names.length)} of 612 enzymes selected`,
  );
  await picker.getByTestId("enzyme-picker-done").click();
  await expect(picker).toHaveCount(0);
}

/**
 * The map annotation group OVE binds its double-click and right-click handlers
 * to, located by the name in its `data-title`.
 *
 * The event is dispatched on the group rather than clicked at its centre: a
 * circular arc's box centre sits inside the circle, and a nearby label group can
 * cover a label's own box, so a pointer click tests OVE's hit geometry rather
 * than our routing. The gesture binding itself is OVE's (`drawAnnotations.js`
 * attaches both handlers to this group).
 */
function mapAnnotation(page: Page, kind: "feature" | "primer", name: string): Locator {
  const className = kind === "feature" ? "veCircularViewFeature" : "veCircularViewPrimer";
  return page
    .locator(`.ove-surface--active[data-panel="map"] g.${className}[data-title*="${name}"]`)
    .first();
}

test("a document pane renders no OVE toolbar, rail, menu bar or status bar", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);

    // The shell's own chrome is present and is the only toolbar.
    await expect(page.getByRole("toolbar", { name: "Document toolbar" })).toBeVisible();
    await expect(page.getByRole("toolbar")).toHaveCount(1);
    await expect(page.getByRole("menubar", { name: "Application menu" })).toBeVisible();

    // The editor is mounted with an empty tool list, so the pinned command
    // containers and the toolbar dropdown widgets are absent from the tree.
    await expect(page.locator('.ove-surface [class*="ve-tool-container-"]')).toHaveCount(0);
    await expect(
      page.locator(".ove-surface .veToolbarDropdown, .ove-surface .veToolbarIcon"),
    ).toHaveCount(0);
    await expect(page.locator(".ove-surface .bp3-navbar")).toHaveCount(0);
    // The status bar is not mounted at all.
    await expect(page.locator(".ove-surface .veStatusBar")).toHaveCount(0);

    // The wrappers the fork always renders exist but never paint. This covers
    // the horizontal row and the wrapped vertical rail from the owner's
    // screenshot: both lived inside `.veToolbar-outer`/`.veToolbar`.
    const chrome = page.locator(".ove-surface .veToolbar-outer, .ove-surface .veToolbar");
    const chromeCount = await chrome.count();
    expect(chromeCount).toBeGreaterThan(0);
    for (let index = 0; index < chromeCount; index += 1) {
      const box = await chrome.nth(index).boundingBox();
      expect(box, `OVE toolbar wrapper ${String(index)} has no painted box`).toBeNull();
    }
    const displays = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          ".ove-surface .veToolbar-outer, .ove-surface .veToolbar",
        ),
      ).map((element) => getComputedStyle(element).display),
    );
    expect(displays.every((display) => display === "none")).toBe(true);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("a feature or primer gesture opens the shell's dialog with the clicked annotation", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);

    // Author a named feature so the gesture target is unambiguous.
    await (await chooseMenuItem(page, "Edit", /^Select All/)).click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    await page.keyboard.press("Control+t");
    const addDialog = page.getByTestId("feature-edit-dialog");
    await addDialog.getByTestId("feature-edit-name").fill("Gesture probe");
    await addDialog.getByTestId("feature-edit-submit").click();
    await expect(addDialog).toHaveCount(0);

    // A double-click on the map annotation opens our dialog, not OVE's.
    const label = mapAnnotation(page, "feature", "Gesture probe");
    await expect(label).toHaveCount(1);
    await label.dispatchEvent("dblclick");
    const editDialog = page.getByTestId("feature-edit-dialog");
    await expect(editDialog).toBeVisible();
    await expect(editDialog.getByTestId("feature-edit-name")).toHaveValue("Gesture probe");
    await expect(editDialog.getByTestId("feature-edit-start")).toHaveValue("1");
    await expect(page.getByTestId("annotation-gesture-refusal")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(editDialog).toHaveCount(0);

    // The right-click menu is the shell's, not OVE's: Edit opens our dialog and
    // Delete is the confirmation-gated shell command. OVE's copy, create,
    // select-inverse, reverse-complement, complement and change-case items are
    // gone because sequence editing belongs to the shell's own menus.
    await label.dispatchEvent("contextmenu", { button: 2, clientX: 420, clientY: 320 });
    const menuItems = page.locator(".bp3-popover .bp3-menu .bp3-menu-item");
    await expect(menuItems).toHaveCount(2);
    const menuText = (await menuItems.allTextContents()).map((text) => text.trim());
    expect(menuText[0]).toContain("Edit Feature…");
    expect(menuText[1]).toContain("Delete Feature");
    expect(menuText.join(" ")).not.toContain("Copy");
    expect(menuText.join(" ")).not.toContain("Change Case");
    await menuItems.first().click();
    await expect(editDialog).toBeVisible();
    await expect(editDialog.getByTestId("feature-edit-name")).toHaveValue("Gesture probe");
    await page.keyboard.press("Escape");
    await expect(editDialog).toHaveCount(0);

    // A primer gesture opens the primer dialog with the primer loaded. A click
    // on the map background leaves a caret instead of the edit dialog's range,
    // so Ctrl+R opens the manual form rather than the strand prompt.
    const mapBox = await page
      .locator('.ove-surface--active[data-panel="map"] .circularViewSvg')
      .first()
      .boundingBox();
    if (mapBox === null) throw new Error("map has no box");
    await page
      .locator('.ove-surface--active[data-panel="map"] .circularViewSvg')
      .first()
      .click({ position: { x: 12, y: Math.round(mapBox.height / 2) } });
    await expect(page.getByTestId("info-selection-spans")).toHaveText("0");
    await page.keyboard.press("Control+r");
    const primerDialog = page.getByTestId("primer-edit-dialog");
    await expect(primerDialog).toBeVisible();
    await primerDialog.getByTestId("primer-identity-name").fill("Map primer");
    await primerDialog.getByTestId("primer-sequence-input").fill(ORIGIN_PRIMER);
    await expect(primerDialog.getByTestId("primer-science-site-count")).toHaveText("1 exact site");
    await primerDialog.getByTestId("primer-edit-submit").click();
    await expect(primerDialog).toHaveCount(0);

    const primerLabel = mapAnnotation(page, "primer", "Map primer");
    await expect(primerLabel).toHaveCount(1);
    await primerLabel.dispatchEvent("dblclick");
    await expect(primerDialog).toBeVisible();
    await expect(primerDialog.getByTestId("primer-identity-name")).toHaveValue("Map primer");
    await page.keyboard.press("Escape");
    await expect(primerDialog).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("a joined feature opens its segment editor with the live OVE preview", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.joined, 1);
    await openView(page, "Features");
    const alphaRow = page
      .getByTestId("features-table")
      .getByTestId("features-table-row")
      .filter({ hasText: "alpha" });
    await expect(alphaRow).toHaveCount(1);
    const revision = await infoText(page, "info-document-revision");

    // alpha is a two-segment join: bases 1-30 and 61-90 on the dialog axis.
    await openView(page, "Map");
    await mapAnnotation(page, "feature", "alpha").dispatchEvent("dblclick");
    const dialog = page.getByTestId("feature-edit-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("feature-edit-name")).toHaveValue("alpha");
    await expect(dialog.getByTestId("feature-edit-segment-0-start")).toHaveValue("1");
    await expect(dialog.getByTestId("feature-edit-segment-0-end")).toHaveValue("30");
    await expect(dialog.getByTestId("feature-edit-segment-1-start")).toHaveValue("61");
    await expect(dialog.getByTestId("feature-edit-segment-1-end")).toHaveValue("90");

    // The preview is the pinned OVE linear view of the feature's own span, so
    // the 90 bp outer span fills the dialog width while the axis stays in bp.
    await expect(dialog.getByTestId("feature-edit-preview-frame")).toBeVisible();
    await expect(dialog.getByTestId("feature-edit-preview-summary")).toHaveText(
      "90 bp / 2 segments = 60 bp",
    );
    await expect(dialog.getByTestId("feature-edit-preview")).toBeVisible();

    // Split the first segment at 15, then merge the two halves back.
    await dialog.getByTestId("feature-edit-split-position").fill("15");
    await dialog.getByTestId("feature-edit-split-segment").click();
    await expect(dialog.getByTestId("feature-edit-segment-row")).toHaveCount(3);
    await dialog.getByTestId("feature-edit-segment-select-0").check();
    await dialog.getByTestId("feature-edit-segment-select-1").check();
    await dialog.getByTestId("feature-edit-merge-segments").click();
    await expect(dialog.getByTestId("feature-edit-segment-row")).toHaveCount(2);

    // Merging both remaining segments collapses the join into one range.
    await dialog.getByTestId("feature-edit-segment-select-0").check();
    await dialog.getByTestId("feature-edit-segment-select-1").check();
    await dialog.getByTestId("feature-edit-merge-segments").click();
    await expect(dialog.getByTestId("feature-edit-segment-row")).toHaveCount(1);
    await dialog.getByTestId("feature-edit-submit").click();
    await expect(dialog).toHaveCount(0);
    expect(await infoText(page, "info-document-revision")).toBe(String(Number(revision) + 1));
    await openView(page, "Features");
    await expect(alphaRow.getByTestId("feature-location")).toHaveText("0–90");

    // A reverse join opens with its arms in transcription order, keeps that
    // order when applied, and a low-first circular wrap stays a wrap.
    await openView(page, "Map");
    await mapAnnotation(page, "feature", "reverse join").dispatchEvent("dblclick");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("feature-edit-segment-0-start")).toHaveValue("91");
    await expect(dialog.getByTestId("feature-edit-segment-0-end")).toHaveValue("120");
    await expect(dialog.getByTestId("feature-edit-segment-1-start")).toHaveValue("31");
    await expect(dialog.getByTestId("feature-edit-segment-1-end")).toHaveValue("60");
    await expect(dialog.getByTestId("feature-edit-location-preview")).toContainText(
      "join(91–120, 31–60)",
    );
    await dialog.getByTestId("feature-edit-submit").click();
    await expect(dialog).toHaveCount(0);
    await openView(page, "Features");
    const reverseRow = page
      .getByTestId("features-table")
      .getByTestId("features-table-row")
      .filter({ hasText: "reverse join" });
    await expect(reverseRow.getByTestId("feature-location")).toHaveText("join(90–120, 30–60)");

    await openView(page, "Map");
    await mapAnnotation(page, "feature", "wrap reverse").dispatchEvent("dblclick");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("feature-edit-location").first()).toContainText("wrap(");
    await expect(dialog.getByTestId("feature-edit-segment-0-start")).toHaveValue("1");
    await expect(dialog.getByTestId("feature-edit-segment-0-end")).toHaveValue("5");
    await expect(dialog.getByTestId("feature-edit-segment-1-start")).toHaveValue("231");
    await expect(dialog.getByTestId("feature-edit-segment-1-end")).toHaveValue("240");
    await dialog.getByTestId("feature-edit-submit").click();
    await expect(dialog).toHaveCount(0);
    await openView(page, "Features");
    const wrapRow = page
      .getByTestId("features-table")
      .getByTestId("features-table-row")
      .filter({ hasText: "wrap reverse" });
    await expect(wrapRow.getByTestId("feature-location")).toHaveText("wrap(230–240, 0–5)");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("the viewer display toolbar follows SnapGene's order and toggles layers", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);
    await openView(page, "Map");
    const nav = page.getByRole("navigation", { name: "Viewer display tools" });
    const ids = await nav
      .getByRole("button")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")));
    expect(ids).toEqual([
      "viewer-tool-enzymes",
      "viewer-tool-features",
      "viewer-tool-primers",
      "viewer-tool-translations",
      "viewer-tool-locations",
      "viewer-tool-alignments",
    ]);

    // The first five are live display toggles in their default state.
    for (const id of [
      "viewer-tool-enzymes",
      "viewer-tool-features",
      "viewer-tool-primers",
    ] as const) {
      await expect(nav.getByTestId(id)).toHaveAttribute("aria-pressed", "true");
    }
    await expect(nav.getByTestId("viewer-tool-translations")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(nav.getByTestId("viewer-tool-locations")).toHaveAttribute("aria-pressed", "true");
    // Alignments are named but deferred.
    const alignments = nav.getByTestId("viewer-tool-alignments");
    await expect(alignments).toBeDisabled();
    await expect(alignments).toHaveAttribute("title", /alignment viewer/u);

    const map = page.locator('.ove-surface--active[data-panel="map"]');
    const features = map.locator("g.veCircularViewFeature");
    await expect(features.first()).toBeVisible();
    await nav.getByTestId("viewer-tool-features").click();
    await expect(nav.getByTestId("viewer-tool-features")).toHaveAttribute("aria-pressed", "false");
    await expect(features).toHaveCount(0);
    await nav.getByTestId("viewer-tool-features").click();
    await expect(features.first()).toBeVisible();

    const numbers = map.locator(".veCircularViewAxisNumber text");
    await expect(numbers.first()).toBeVisible();
    await nav.getByTestId("viewer-tool-locations").click();
    await expect(nav.getByTestId("viewer-tool-locations")).toHaveAttribute("aria-pressed", "false");
    await expect(numbers).toHaveCount(0);
    await nav.getByTestId("viewer-tool-locations").click();
    await expect(numbers.first()).toBeVisible();

    // Display checks are per document, so they survive a view switch.
    await nav.getByTestId("viewer-tool-features").click();
    await expect(nav.getByTestId("viewer-tool-features")).toHaveAttribute("aria-pressed", "false");
    await openView(page, "Sequence");
    await expect(nav.getByTestId("viewer-tool-features")).toHaveAttribute("aria-pressed", "false");
    await openView(page, "Map");
    await expect(nav.getByTestId("viewer-tool-features")).toHaveAttribute("aria-pressed", "false");

    // A second document starts from its own defaults while the first keeps its
    // off state; returning to the first proves the rail follows the document.
    await openFile(page, app, workspace.second, 2);
    await expect(nav.getByTestId("viewer-tool-features")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("document-tab").first().click();
    await expect(nav.getByTestId("viewer-tool-features")).toHaveAttribute("aria-pressed", "false");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("one enzyme selection drives the map labels through a change, a tab switch, an incremental open and a closed-document reopen", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);

    // A fresh session shows sites: the built-in "Common cutters" set (the 14
    // curated six-base cutters), so the map draws cut labels without a choice
    // and the site table lists sites rather than asking for a selection.
    // (OVE's label relaxer may fold neighbouring labels into a `+N` group, so
    // the default is asserted on named labels and on the table's enzymes
    // coming from the same selection.)
    await expect
      .poll(async () => labelTexts(mapLabels(page)))
      .toEqual(expect.arrayContaining(["BamHI", "HindIII", "PstI"]));
    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzymes-empty-selection")).toHaveCount(0);
    await expect(page.getByTestId("enzymes-summary")).toContainText("for 14 selected enzymes");
    const siteEnzymes = new Set(
      (await page.getByTestId("enzyme-name").allTextContents()).map((text) => text.trim()),
    );
    expect(siteEnzymes.size).toBeGreaterThan(0);
    for (const enzyme of siteEnzymes) {
      expect(
        [
          "EcoRI",
          "BamHI",
          "HindIII",
          "NotI",
          "XhoI",
          "SalI",
          "XbaI",
          "NcoI",
          "NdeI",
          "PstI",
          "KpnI",
          "SacI",
          "SmaI",
          "EcoRV",
        ],
        `${enzyme} is in the default selection`,
      ).toContain(enzyme);
    }
    await openView(page, "Map");

    // An explicitly cleared selection draws nothing, and still cuts nothing.
    await chooseEnzymes(page, []);
    await expect.poll(async () => labelTexts(mapLabels(page))).toEqual([]);
    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzymes-empty-selection")).toBeVisible();
    await openView(page, "Map");

    await chooseEnzymes(page, ["BamHI", "EcoRI"]);
    await expect.poll(async () => labelTexts(mapLabels(page))).toEqual(["BamHI", "EcoRI"]);

    // A different selection replaces the labels instead of adding to them.
    await chooseEnzymes(page, ["KpnI"]);
    await expect.poll(async () => labelTexts(mapLabels(page))).toEqual(["KpnI"]);

    // The Enzymes view and the map now read one selection.
    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzymes-summary")).toContainText("1 site for 1 selected enzyme");
    await expect(page.getByTestId("enzyme-name")).toHaveText(["KpnI"]);

    // A tab switch keeps the labels (the surface stays mounted and is repainted).
    await openView(page, "Map");
    await expect.poll(async () => labelTexts(mapLabels(page))).toEqual(["KpnI"]);

    // Opening a second document registers it on the live authority; the map
    // that is already open stays mounted instead of being rebuilt.
    const mapEditor = page.locator(".ove-surface--active[data-panel='map'] .veEditor").first();
    const beforeIncrementalOpen = await mapEditor.elementHandle();
    expect(beforeIncrementalOpen).not.toBeNull();
    await openFile(page, app, workspace.second, 2);
    await expect
      .poll(async () =>
        beforeIncrementalOpen === null
          ? false
          : beforeIncrementalOpen.evaluate((node) => node.isConnected),
      )
      .toBe(true);

    await page.getByTestId("document-tab").first().click();
    await expect(page.locator('.ove-surface--active[data-panel="map"]')).toBeVisible();
    await expect.poll(async () => labelTexts(mapLabels(page))).toEqual(["KpnI"]);

    // Reopening an id this workspace already closed registers it again on the
    // live authority and opens a fresh session in place, without a rebuild.
    // Saving the second document as a project gives it an id the app restores
    // verbatim, so closing and reopening it reaches that path: the reopened
    // document's own map mounts, while the other document's map stays mounted
    // and keeps the enzyme selection it already shows.
    await page.getByTestId("document-tab").nth(1).click();
    const projectTarget = path.join(workspace.root, "second.sdna");
    await saveActiveAs(page, app, projectTarget);
    await page.getByTestId("document-tab-close").nth(1).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await openFile(page, app, projectTarget, 2);
    await expect(page.locator('.ove-surface--active[data-panel="map"]')).toBeVisible();
    await expect
      .poll(async () =>
        beforeIncrementalOpen === null
          ? false
          : beforeIncrementalOpen.evaluate((node) => node.isConnected),
      )
      .toBe(true);

    await page.getByTestId("document-tab").first().click();
    await expect(page.locator('.ove-surface--active[data-panel="map"]')).toBeVisible();
    await expect.poll(async () => labelTexts(mapLabels(page))).toEqual(["KpnI"]);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("the cut-site menu opens the read-out its label names", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);

    const label = page
      .locator('.ove-surface--active[data-panel="map"] text.veCircularViewCutsite')
      .first();
    await expect(label).toHaveCount(1);
    const name = (await label.textContent())?.trim() ?? "";
    expect(name.length).toBeGreaterThan(0);

    await label.dispatchEvent("contextmenu", { button: 2, clientX: 420, clientY: 320 });
    const item = page.locator(".bp3-popover .bp3-menu .bp3-menu-item", {
      hasText: "View Cut Site Properties",
    });
    await expect(item).toHaveCount(1);
    await item.click();

    // The item must open the same read-out the label's double-click opens, not
    // resolve to nothing: OVE's `viewCutsiteProperties` command activates a
    // Properties panel this mount does not render.
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Enzyme -");
    await expect(dialog).toContainText(name);
    expect(await infoText(page, "info-document-revision")).toBe("0");

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("the map's background menu offers only the shell command that exists", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.puc19, 1);
    expect(await infoText(page, "info-document-revision")).toBe("0");

    const svg = page.locator('.ove-surface--active[data-panel="map"] .circularViewSvg').first();
    const box = await svg.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) throw new Error("map has no box");
    const surfaceBox = await page.locator('.ove-surface--active[data-panel="map"]').boundingBox();
    if (surfaceBox === null) throw new Error("map surface has no box");
    // The circular SVG carries a fit transform and is clipped by the surface,
    // so click a point inside both boxes: 12 px within the visible map area.
    const clickX = Math.max(box.x, surfaceBox.x) + 12;
    const clickY =
      Math.max(box.y, surfaceBox.y) +
      Math.round(
        Math.min(box.y + box.height, surfaceBox.y + surfaceBox.height) -
          Math.max(box.y, surfaceBox.y),
      ) /
        2;
    await page.mouse.click(clickX, clickY, { button: "right" });

    // OVE's Insert, Rotate To Caret Position, Create and View Full Sequence
    // Translations are replaced: Select All is the one shell command a plain
    // background click can honour, because it clears the range selection.
    const items = page.locator(".bp3-popover .bp3-menu .bp3-menu-item");
    await expect(items).toHaveCount(1);
    const text = (await items.first().textContent())?.trim() ?? "";
    expect(text).toContain("Select All");
    for (const absent of ["Insert", "Rotate To Caret Position", "Create", "Full Sequence"]) {
      expect(text).not.toContain(absent);
    }

    await items.first().click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    // Selecting is a view/core-selection action, not a document edit.
    expect(await infoText(page, "info-document-revision")).toBe("0");
    expect(await infoText(page, "info-document-history")).toBe("");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
