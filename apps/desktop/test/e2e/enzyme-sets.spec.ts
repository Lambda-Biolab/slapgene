import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
 * Enzyme sets over the full 612-record catalogue.
 *
 * The whole flow runs against the real Electron renderer, the real core
 * authority and the real in-process `@slapgene/science` operations. The
 * committed pUC19 GenBank fixture is copied into a temporary workspace, and the
 * same user-data directory is reused for a relaunch so the saved-set persistence
 * is the real settings service, not renderer state.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "enzyme-sets-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const PUC19_LENGTH = 2686;

const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly source: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-enzyme-sets-"));
  const source = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, source);
  return { root, userDataDir: path.join(root, "user-data"), source };
}

function launchEnvironment(workspace: Workspace): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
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

async function setNextSavePath(app: ElectronApplication, next: string): Promise<void> {
  await app.evaluate((_electron, savePath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextSavePath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextSavePath(savePath);
  }, next);
}

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp): Promise<void> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  const entry = page
    .getByRole("menu", { name: `${menu} menu` })
    .getByRole("menuitem", { name: item });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
}

async function openPicker(page: Page): Promise<Locator> {
  await chooseMenuItem(page, "Enzymes", /^Choose Enzymes/);
  const picker = page.getByTestId("enzyme-picker-dialog");
  await expect(picker).toBeVisible();
  return picker;
}

async function chooseEnzymeSet(page: Page, item: RegExp): Promise<void> {
  await page.getByRole("menuitem", { name: "Enzymes", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Enzymes menu" });
  const parent = menu.getByRole("menuitem", { name: "Use Enzyme Set", exact: true });
  await expect(parent).toHaveAttribute("aria-haspopup", "menu");
  await parent.click();
  await expect(parent).toHaveAttribute("aria-expanded", "true");
  const submenu = page.getByRole("menu", { name: "Use Enzyme Set", exact: true });
  const entry = submenu.getByRole("menuitem", { name: item });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
}

async function openManageEnzymeSets(page: Page): Promise<Locator> {
  await chooseMenuItem(page, "Enzymes", /^Manage Enzyme Sets/);
  const dialog = page.getByTestId("enzyme-sets-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

function mapLabels(page: Page): Locator {
  return page.locator('.ove-surface--active[data-panel="map"] text.veCircularViewCutsite');
}

test("searches 612 enzymes by name and site, selects a 4-base cutter and saves a persisted set", async () => {
  const workspace = createWorkspace();
  let { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    const picker = await openPicker(page);
    await expect(picker.getByTestId("enzyme-picker-count")).toContainText(
      "14 of 612 enzymes selected",
    );
    await expect(picker.getByRole("checkbox")).toHaveCount(612);

    // Search by recognition site: BsaI's GGTCTC also matches its isoschizomers.
    const search = picker.getByTestId("enzyme-picker-search");
    await search.fill("GGTCTC");
    await expect(picker.getByRole("checkbox")).toHaveCount(4);
    await expect(
      picker.getByRole("checkbox", { name: "BsaI (GGTCTC)", exact: true }),
    ).toBeVisible();

    // A double cutter typed by name is refused with the science message.
    await search.fill("AloI");
    await expect(picker.getByRole("checkbox")).toHaveCount(0);
    await expect(picker.getByTestId("enzyme-picker-double-cutter")).toContainText(
      "AloI cuts twice",
    );
    await expect(picker.getByTestId("enzyme-picker-double-cutter")).toContainText(
      "cannot represent it",
    );

    // Choose EcoRI (name) and MboI (a 4-base cutter) from an empty selection.
    await picker.getByTestId("enzyme-picker-select-none").click();
    await search.fill("EcoRI");
    await picker.getByRole("checkbox", { name: "EcoRI (GAATTC)", exact: true }).check();
    await search.fill("MboI");
    await picker.getByRole("checkbox", { name: "MboI (GATC)", exact: true }).check();
    await expect(picker.getByTestId("enzyme-picker-count")).toContainText(
      "2 of 612 enzymes selected",
    );

    // Save the current selection as a user set through the real settings service.
    await search.fill("");
    // A bundled set name is reserved, so the picker cannot shadow it.
    await picker.getByTestId("enzyme-set-name").fill("Type IIS");
    await picker.getByTestId("enzyme-set-save").click();
    await expect(picker.getByTestId("enzyme-set-error")).toContainText("bundled set");
    await picker.getByTestId("enzyme-set-name").fill("Pair plus MboI");
    await picker.getByTestId("enzyme-set-save").click();
    await expect(picker.getByTestId("enzyme-set-apply-saved-Pair plus MboI")).toBeVisible();
    await expect(picker.getByTestId("enzyme-set-error")).toHaveCount(0);
    await picker.getByTestId("enzyme-picker-done").click();

    // The map, the Enzymes view and the digest read that one selection. The
    // map's label relaxer may group neighbours, so both names are checked as
    // members rather than as the complete label list.
    const labelTexts = async (): Promise<readonly string[]> =>
      (await mapLabels(page).allTextContents()).map((text) => text.trim()).filter(Boolean);
    await expect.poll(labelTexts).toEqual(expect.arrayContaining(["EcoRI", "MboI"]));
    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzymes-summary")).toContainText("for 2 selected enzymes");
    const names = (await page.getByTestId("enzyme-name").allTextContents()).map((text) =>
      text.trim(),
    );
    expect(names).toEqual(expect.arrayContaining(["EcoRI", "MboI"]));

    // Digest agrees and names MboI too, including its 4-base sites.
    await chooseMenuItem(page, "Actions", /^Digest into Fragments/);
    const digest = page.getByTestId("digest-dialog");
    await expect(digest).toBeVisible();
    await expect(digest.getByTestId("digest-document")).toContainText("EcoRI + MboI");
    const fragmentRows = digest
      .getByTestId("digest-fragment-table")
      .getByTestId("digest-fragment-table-row");
    await expect(fragmentRows.first()).toBeVisible();
    await digest.getByRole("button", { name: "Close" }).click();
    await expect(digest).toHaveCount(0);

    // Relaunch against the same user-data directory: the named set survives.
    await forceExit(app);
    ({ app, page } = await launch(workspace));
    await openFile(page, app, workspace.source);
    const reopened = await openPicker(page);
    await expect(reopened.getByTestId("enzyme-set-apply-saved-Pair plus MboI")).toBeVisible();
    await reopened.getByTestId("enzyme-set-apply-saved-Pair plus MboI").click();
    await expect(reopened.getByTestId("enzyme-picker-count")).toContainText(
      "2 of 612 enzymes selected",
    );
    await reopened.getByTestId("enzyme-picker-done").click();
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("renders an origin-wrapping digest from length and residues", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    const picker = await openPicker(page);
    await picker.getByTestId("enzyme-picker-select-none").click();
    const search = picker.getByTestId("enzyme-picker-search");
    await search.fill("EcoRI");
    await picker.getByRole("checkbox", { name: "EcoRI (GAATTC)", exact: true }).check();
    await search.fill("BamHI");
    await picker.getByRole("checkbox", { name: "BamHI (GGATCC)", exact: true }).check();
    await picker.getByTestId("enzyme-picker-done").click();

    await chooseMenuItem(page, "Actions", /^Digest into Fragments/);
    const digest = page.getByTestId("digest-dialog");
    await expect(digest.getByTestId("digest-summary")).toContainText(
      "2 fragments from the circular document",
    );
    const rows = digest
      .getByTestId("digest-fragment-table")
      .getByTestId("digest-fragment-table-row");
    await expect(rows).toHaveCount(2);
    const lengths = await digest.getByTestId("digest-fragment-length").allTextContents();
    expect(lengths.map((text) => text.replaceAll(",", ""))).toEqual(["21", "2665"]);
    const residues = digest.getByTestId("digest-fragment-residues");
    await expect(residues.nth(0)).toHaveText("AATTCGAGCTCGGTACCCGGG");
    expect((await residues.nth(1).textContent())?.length).toBe(2665);
    const ends = digest.getByTestId("digest-fragment-end");
    await expect(ends.nth(1)).toContainText("396");
    await expect(ends.nth(1)).toContainText("wraps origin");
    // Every displayed boundary stays inside the 2,686 bp molecule even though
    // the science returned a raw boundary at the origin.
    for (const text of await ends.allTextContents()) {
      const value = Number.parseInt(text.replace(/\D/gu, ""), 10);
      expect(value).toBeGreaterThan(0);
      expect(value).toBeLessThanOrEqual(PUC19_LENGTH);
    }
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("renders Use Enzyme Set as a flyout and returns focus on ArrowLeft", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    const trigger = page.getByRole("menuitem", { name: "Enzymes", exact: true });
    await trigger.click();
    const menu = page.getByRole("menu", { name: "Enzymes menu" });
    const parent = menu.getByRole("menuitem", { name: "Use Enzyme Set", exact: true });
    // The submenu opens from the keyboard: Down selects the row, Enter opens it.
    await page.keyboard.press("ArrowDown");
    await expect(parent).toBeFocused();
    await page.keyboard.press("Enter");
    const submenu = page.getByRole("menu", { name: "Use Enzyme Set", exact: true });
    await expect(submenu).toBeVisible();
    // Opening moves focus into the submenu, as a menu pattern requires.
    await expect(submenu.getByRole("menuitem").first()).toBeFocused();

    // The flyout sits beside the top-level menu instead of widening its scroll
    // container; it must never scroll the parent menu sideways or run off screen.
    const placement = await page.evaluate(() => {
      const outer = document.querySelector<HTMLElement>('[role="menu"][aria-label="Enzymes menu"]');
      const inner = document.querySelector<HTMLElement>(
        '[role="menu"][aria-label="Use Enzyme Set"]',
      );
      if (outer === null || inner === null) return null;
      const outerRect = outer.getBoundingClientRect();
      const innerRect = inner.getBoundingClientRect();
      return {
        scrollLeft: outer.scrollLeft,
        scrollWidth: outer.scrollWidth,
        clientWidth: outer.clientWidth,
        outerRight: outerRect.right,
        innerLeft: innerRect.left,
        innerRight: innerRect.right,
        viewportWidth: window.innerWidth,
      };
    });
    expect(placement, "flyout placement is not mounted").not.toBeNull();
    if (placement === null) throw new Error("flyout placement is not mounted");
    expect(placement.scrollLeft).toBe(0);
    expect(placement.scrollWidth).toBe(placement.clientWidth);
    expect(placement.innerLeft).toBeGreaterThan(placement.outerRight);
    expect(placement.innerRight).toBeLessThanOrEqual(placement.viewportWidth);

    // Right does not belong to a one-level submenu: it must neither switch the
    // top-level menu nor drop the focus that is inside the nested menu.
    await page.keyboard.press("ArrowRight");
    await expect(submenu).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(submenu.getByRole("menuitem").first()).toBeFocused();

    // Left closes the submenu and returns focus to the row that opened it.
    await page.keyboard.press("ArrowLeft");
    await expect(submenu).toHaveCount(0);
    await expect(parent).toBeFocused();
    await expect(parent).toHaveAttribute("aria-expanded", "false");
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/**
 * Bundled-set selection, named-set management and the set-file round trip.
 *
 * The flow uses only the real menu, dialog and settings service: choose a custom
 * two-enzyme selection and save it, apply Type IIS from Use Enzyme Set, apply the
 * saved set back, rename and delete it, export through the real save seam,
 * import the file back, then relaunch against the same user-data directory and
 * apply the imported set again.
 */
test("applies bundled sets, manages a named set and round-trips a set file", async () => {
  const workspace = createWorkspace();
  let { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);

    // A custom selection is a distinct saved set, not a copy of a bundled one.
    const picker = await openPicker(page);
    await picker.getByTestId("enzyme-picker-select-none").click();
    const search = picker.getByTestId("enzyme-picker-search");
    await search.fill("EcoRI");
    await picker.getByRole("checkbox", { name: "EcoRI (GAATTC)", exact: true }).check();
    await search.fill("MboI");
    await picker.getByRole("checkbox", { name: "MboI (GATC)", exact: true }).check();
    await picker.getByTestId("enzyme-picker-done").click();

    // Save the current selection through the menu command and the settings path.
    await chooseMenuItem(page, "Enzymes", /^Save Enzyme Set/);
    const savedDialog = page.getByTestId("enzyme-sets-dialog");
    await expect(savedDialog).toBeVisible();
    await savedDialog.getByTestId("enzyme-sets-name").fill("Pair plus MboI");
    await savedDialog.getByTestId("enzyme-sets-create-button").click();
    await expect(savedDialog.getByTestId("enzyme-sets-status")).toContainText(
      "Pair plus MboI saved with 2 enzymes",
    );
    await savedDialog.getByTestId("enzyme-sets-done").click();
    await expect(savedDialog).toHaveCount(0);

    // The bundled set is a catalog predicate; the menu applies it immediately
    // and the table footer and status bar follow the session selection.
    await chooseEnzymeSet(page, /^Type IIS \(96\)/);
    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzymes-summary")).toContainText("for 96 selected enzymes");
    await expect(page.getByTestId("enzyme-overview-set")).toHaveText("Type IIS");
    await expect(page.getByTestId("enzyme-overview-selection")).toContainText(
      "96 selected enzymes",
    );
    await expect(page.getByTestId("status-enzyme-set")).toContainText("Type IIS");
    await expect(page.getByTestId("status-enzyme-count")).toContainText("96 selected");

    // The checked state is the session selection matching the set exactly.
    await page.getByRole("menuitem", { name: "Enzymes", exact: true }).click();
    const menu = page.getByRole("menu", { name: "Enzymes menu" });
    await menu.getByRole("menuitem", { name: "Use Enzyme Set", exact: true }).click();
    await expect(
      page
        .getByRole("menu", { name: "Use Enzyme Set", exact: true })
        .getByRole("menuitem", { name: /^Type IIS \(96\)/ }),
    ).toContainText("current");
    await page.keyboard.press("Escape");

    // Export the current selection through the menu command and its save seam.
    const menuExport = path.join(workspace.root, "type-iis.txt");
    await setNextSavePath(app, menuExport);
    await chooseMenuItem(page, "Enzymes", /^Export Enzyme Set/);
    await expect.poll(() => existsSync(menuExport)).toBe(true);
    const menuText = readFileSync(menuExport, "utf8");
    expect(menuText).toContain("# SlapGene enzyme sets");
    const menuEnzymes = menuText
      .split("\n")
      .find((line) => line.startsWith("Type IIS\t"))
      ?.split("\t")[1];
    expect(menuEnzymes?.split(",")).toHaveLength(96);

    // Apply the saved set after changing the selection: the footer follows it.
    await chooseEnzymeSet(page, /^Pair plus MboI \(2\)/);
    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzyme-overview-set")).toHaveText("Pair plus MboI");
    await expect(page.getByTestId("enzyme-overview-selection")).toContainText("2 selected enzymes");
    await expect(page.getByTestId("enzymes-summary")).toContainText("for 2 selected enzymes");
    await expect(page.getByTestId("status-enzyme-set")).toContainText("Pair plus MboI");

    // Manage: export the saved set, rename it, delete it, then import it back.
    const dialog = await openManageEnzymeSets(page);
    const exportPath = path.join(workspace.root, "pair-plus-mboi.txt");
    await setNextSavePath(app, exportPath);
    await dialog.getByTestId("enzyme-set-export-saved-Pair plus MboI").click();
    await expect(dialog.getByTestId("enzyme-sets-status")).toContainText(
      "exported as pair-plus-mboi.txt",
    );
    const text = readFileSync(exportPath, "utf8");
    expect(text).toContain("# SlapGene enzyme sets");
    expect(text).toContain("Pair plus MboI\t");
    const enzymes = text
      .split("\n")
      .find((line) => line.startsWith("Pair plus MboI\t"))
      ?.split("\t")[1];
    expect(enzymes?.split(",").sort()).toEqual(["EcoRI", "MboI"]);

    await dialog.getByTestId("enzyme-set-saved-Pair plus MboI").click();
    await dialog.getByTestId("enzyme-sets-rename-name").fill("Pair renamed");
    await dialog.getByTestId("enzyme-sets-rename-button").click();
    await expect(dialog.getByTestId("enzyme-sets-status")).toContainText(
      "Pair plus MboI renamed to Pair renamed",
    );
    await expect(dialog.getByTestId("enzyme-set-saved-Pair renamed")).toBeVisible();
    await dialog.getByTestId("enzyme-set-delete-saved-Pair renamed").click();
    await expect(dialog.getByTestId("enzyme-set-saved-Pair renamed")).toHaveCount(0);

    await setNextOpenPath(app, exportPath);
    await dialog.getByTestId("enzyme-sets-import").click();
    await expect(dialog.getByTestId("enzyme-sets-status")).toContainText(
      "Imported 1 set(s) from pair-plus-mboi.txt",
    );
    await expect(dialog.getByTestId("enzyme-set-saved-Pair plus MboI")).toBeVisible();
    await dialog.getByTestId("enzyme-sets-done").click();
    await expect(dialog).toHaveCount(0);

    // The saved set is real settings data: a relaunch lists and applies it.
    await forceExit(app);
    ({ app, page } = await launch(workspace));
    await openFile(page, app, workspace.source);
    await chooseEnzymeSet(page, /^Pair plus MboI \(2\)/);
    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzyme-overview-set")).toHaveText("Pair plus MboI");
    await expect(page.getByTestId("status-enzyme-set")).toContainText("Pair plus MboI");
    await expect(page.getByTestId("enzymes-summary")).toContainText("for 2 selected enzymes");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
