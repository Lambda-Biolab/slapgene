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
 * Enzyme noncutters, the Numbers/Lines site overview and persistent per-site
 * highlighting, driven through the real Electron renderer, the real core
 * authority and the real in-process `@slapgene/science` site search.
 *
 * The committed pUC19 GenBank fixture is copied into a temporary workspace. The
 * default "Common cutters" set is left in place: on pUC19 it cuts with ten of
 * its fourteen enzymes and names the other four, so the noncutter count and the
 * list are the science's answer for a real plasmid rather than a synthetic one.
 *
 * Highlighting is a view fact, never a document edit. The test proves it: the
 * revision and History counters are read before and after, and two Save As
 * writes (one before the highlight, one after) must be byte-identical.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "enzyme-sites-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");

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
  readonly second: string;
  readonly baselineSave: string;
  readonly highlightedSave: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-enzyme-sites-"));
  const source = path.join(root, "pUC19.gb");
  const second = path.join(root, "second.gb");
  copyFileSync(PUC19_FIXTURE, source);
  copyFileSync(PUC19_FIXTURE, second);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    source,
    second,
    baselineSave: path.join(root, "baseline.gb"),
    highlightedSave: path.join(root, "highlighted.gb"),
  };
}

type Seam = {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
};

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
  // Without a window manager a second Electron window can stay unfocused and
  // Chromium then throttles animation frames, so a click's stability check
  // never resolves. Showing and focusing the window keeps the render live.
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
  });
  await page.bringToFront();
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

async function setSeamPath(
  app: ElectronApplication,
  key: "setNextOpenPath" | "setNextSavePath",
  next: string,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: Seam })
        .__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  tabs: number,
): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(tabs);
}

async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextSavePath", target);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  const entry = page.getByRole("menu", { name: "File menu" }).getByRole("menuitem", {
    name: "Save As…",
  });
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
  await expect.poll(() => existsSync(target)).toBe(true);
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

interface Facts {
  readonly revision: string;
  readonly history: string;
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      revision: text("info-document-revision"),
      history: text("info-document-history"),
    };
  });
}

function siteRows(page: Page) {
  return page.getByTestId("enzymes-table").getByTestId("enzymes-table-row");
}

function overviewRows(page: Page) {
  return page.getByTestId("enzyme-overview-table").getByTestId("enzyme-overview-row");
}

function goldSwatches(page: Page) {
  return page.getByTestId("enzyme-highlight-gold");
}

/** The active map's enzyme-label text nodes, joined so grouping cannot hide one. */
function mapLabels(page: Page): Locator {
  return page.locator('.ove-surface--active[data-panel="map"] text.veCircularViewCutsite');
}

async function mapLabelText(page: Page): Promise<string> {
  return (await mapLabels(page).allTextContents()).join(" | ");
}

test("names pUC19's noncutters, switches the site overview presentation and keeps a highlight outside the document", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source, 1);
    const before = await facts(page);
    expect(before.revision).toBe("0");
    await saveAs(page, app, workspace.baselineSave);
    const baselineBytes = readFileSync(workspace.baselineSave);

    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzymes-summary")).toContainText("for 14 selected enzymes");

    // Four of the default fourteen six-base cutters do not cut pUC19.
    const banner = page.getByTestId("enzymes-banner");
    await expect(banner.getByTestId("enzymes-noncutter-count")).toHaveText(
      "4 noncutters in this selection of 14",
    );
    await banner.getByTestId("view-noncutters").click();
    const panel = page.getByTestId("noncutter-panel");
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId("noncutter-row")).toHaveCount(4);
    await expect(panel.getByTestId("noncutters-summary")).toContainText(
      "4 of 14 selected enzymes cut nothing here",
    );
    const noncutterNames = await panel.getByTestId("noncutter-name").allTextContents();
    const noncutterSites = await panel.getByTestId("noncutter-site").allTextContents();
    // Catalog order, the same order the chosen set is resolved in.
    expect(noncutterNames.map((name) => name.trim())).toEqual(["XhoI", "EcoRV", "NcoI", "NotI"]);
    expect(noncutterSites.map((site) => site.trim())).toEqual([
      "CTCGAG",
      "GATATC",
      "CCATGG",
      "GCGGCCGC",
    ]);
    // Close it again so the zero-noncutter pass below opens rather than hides it.
    await banner.getByTestId("view-noncutters").click();
    await expect(panel).toHaveCount(0);

    // Numbers is the default presentation: one row per selected enzyme, with
    // its 1-based cut positions and a named value for a noncutter.
    await expect(overviewRows(page)).toHaveCount(14);
    await expect(page.getByTestId("enzyme-overview-location-numbers")).toHaveCount(14);
    const ecoRow = overviewRows(page).filter({ hasText: "EcoRI" });
    await expect(ecoRow.getByTestId("enzyme-overview-location-numbers")).toHaveText("397");
    await expect(ecoRow.getByTestId("enzyme-overview-sites")).toHaveText("1");
    const notRow = overviewRows(page).filter({ hasText: "NotI" });
    await expect(notRow.getByTestId("enzyme-overview-location-numbers")).toHaveText("none");
    await expect(notRow.getByTestId("enzyme-overview-sites")).toHaveText("0");

    // Lines draws one vertical mark per site over the whole molecule, with the
    // 1-based position in the mark's tooltip.
    await page.getByTestId("overview-lines").click();
    await expect(page.getByTestId("enzyme-overview-location-lines")).toHaveCount(14);
    await expect(page.getByTestId("enzyme-overview-line")).toHaveCount(10);
    const ecoMark = ecoRow.getByTestId("enzyme-overview-line");
    await expect(ecoMark).toHaveCount(1);
    await expect(ecoMark).toHaveAttribute("data-cut", "397");
    await expect(ecoMark).toHaveAttribute("title", /cut 397, top strand/);

    // Sorting and the shared filter keep working in either presentation.
    const sitesSort = page
      .getByTestId("enzyme-overview-table")
      .getByRole("button", { name: /^Sites/ });
    await sitesSort.click();
    await expect(page.getByTestId("enzyme-overview-sites").first()).toHaveText("0");
    await sitesSort.click();
    await expect(page.getByTestId("enzyme-overview-sites").first()).toHaveText("1");
    const filter = page.getByRole("searchbox", { name: "Filter Site overview" });
    await filter.fill("EcoRI");
    await expect(overviewRows(page)).toHaveCount(1);
    await filter.fill("");
    await expect(overviewRows(page)).toHaveCount(14);

    // Highlight the first site row (the lowest cut): persistent session state.
    await expect(siteRows(page)).toHaveCount(10);
    await siteRows(page).first().click();
    const highlightedEnzyme = await page.getByTestId("enzyme-name").first().textContent();
    await expect(page.getByTestId("highlight-selected-site")).toBeEnabled();
    await page.getByTestId("highlight-selected-site").click();
    await expect(page.getByTestId("enzyme-highlight-count")).toHaveText("1 highlighted site");
    await expect(goldSwatches(page)).toHaveCount(1);
    await expect(goldSwatches(page).first()).toHaveAttribute("data-gold-token", "#d4af37");

    // The pinned OVE build cannot paint a per-site label; the refusal is shown
    // with its exact file:line evidence instead of a fake gold label.
    const notice = page.getByTestId("enzyme-highlight-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("Map and Sequence");
    await expect(notice).toContainText("CircularView/Cutsites.js:43");
    await expect(notice).toContainText("RowItem/Labels.js:293");

    // A view switch does not lose it: the highlight is not table-local state.
    await openView(page, "Map");
    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzyme-highlight-count")).toHaveText("1 highlighted site");
    await expect(goldSwatches(page)).toHaveCount(1);
    expect(
      (await page.getByTestId("enzyme-name").first().textContent())?.startsWith(
        highlightedEnzyme?.trim() ?? "",
      ),
    ).toBe(true);

    // Highlighting changed nothing the document owns.
    const after = await facts(page);
    expect(after.revision).toBe(before.revision);
    expect(after.history).toBe(before.history);
    await saveAs(page, app, workspace.highlightedSave);
    const highlightedBytes = readFileSync(workspace.highlightedSave);
    expect(highlightedBytes.equals(baselineBytes)).toBe(true);

    // Clear the selected site, then all sites.
    await siteRows(page).first().click();
    await page.getByTestId("clear-selected-highlight").click();
    await expect(page.getByTestId("enzyme-highlight-count")).toHaveText("0 highlighted sites");
    await expect(goldSwatches(page)).toHaveCount(0);
    await siteRows(page).first().click();
    await page.getByTestId("highlight-selected-site").click();
    await expect(page.getByTestId("enzyme-highlight-count")).toHaveText("1 highlighted site");
    await page.getByTestId("clear-all-highlights").click();
    await expect(page.getByTestId("enzyme-highlight-count")).toHaveText("0 highlighted sites");

    // A document switch clears the state instead of re-attaching it.
    await siteRows(page).first().click();
    await page.getByTestId("highlight-selected-site").click();
    await expect(page.getByTestId("enzyme-highlight-count")).toHaveText("1 highlighted site");
    await openFile(page, app, workspace.second, 2);
    await page.getByTestId("document-tab").filter({ hasText: "pUC19" }).first().click();
    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzyme-highlight-count")).toHaveText("0 highlighted sites");
    await expect(goldSwatches(page)).toHaveCount(0);

    // Zero noncutters is a named empty state, not an empty table.
    await chooseMenuItem(page, "Enzymes", /^Choose Enzymes/);
    const picker = page.getByTestId("enzyme-picker-dialog");
    await expect(picker).toBeVisible();
    await picker.getByTestId("enzyme-picker-select-none").click();
    const search = picker.getByTestId("enzyme-picker-search");
    await search.fill("EcoRI");
    await picker.getByRole("checkbox", { name: "EcoRI (GAATTC)", exact: true }).check();
    await search.fill("BamHI");
    await picker.getByRole("checkbox", { name: "BamHI (GGATCC)", exact: true }).check();
    await picker.getByTestId("enzyme-picker-done").click();
    await expect(page.getByTestId("enzymes-noncutter-count")).toHaveText(
      "0 noncutters in this selection",
    );
    await page.getByTestId("view-noncutters").click();
    const empty = page.getByTestId("noncutters-empty");
    await expect(empty).toBeVisible();
    await expect(empty).toContainText(
      "No noncutters: all 2 selected enzymes have a recognition site in this document.",
    );
    await expect(page.getByTestId("noncutter-row")).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("sorts the overview, expands fragment sizes, shows site facts and toggles shell visibility", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source, 1);
    await openView(page, "Enzymes");
    const overview = page.getByTestId("enzyme-overview-table");
    await expect(overview.getByTestId("enzyme-overview-row")).toHaveCount(14);
    await expect(page.getByTestId("enzyme-overview-selection")).toHaveText("14 selected enzymes");

    // Every header sorts; the active column exposes aria-sort and the rows are
    // a non-decreasing, then non-increasing, list of site counts.
    const sitesHeader = overview.getByRole("columnheader", { name: "Sites", exact: true });
    await expect(sitesHeader).toHaveAttribute("aria-sort", "none");
    await sitesHeader.getByRole("button").click();
    await expect(sitesHeader).toHaveAttribute("aria-sort", "ascending");
    const siteCounts = async (): Promise<number[]> =>
      (await page.getByTestId("enzyme-overview-sites").allTextContents()).map((text) =>
        Number.parseInt(text.trim(), 10),
      );
    const ascending = await siteCounts();
    expect(ascending).toEqual([...ascending].sort((left, right) => left - right));
    expect(ascending[0]).toBe(0);
    await sitesHeader.getByRole("button").click();
    await expect(sitesHeader).toHaveAttribute("aria-sort", "descending");
    const descending = await siteCounts();
    expect(descending).toEqual([...descending].sort((left, right) => right - left));
    expect(descending[descending.length - 1]).toBe(0);

    // Location sorting places every noncutter after the enzymes that cut.
    const locationHeader = overview.getByRole("columnheader", {
      name: "Location",
      exact: true,
    });
    await locationHeader.getByRole("button").click();
    await expect(locationHeader).toHaveAttribute("aria-sort", "ascending");
    await expect(page.getByTestId("enzyme-overview-sites").last()).toHaveText("0");

    // The double-arrow popup offers the four reviewed commands.
    await page.getByTestId("enzyme-overview-popup").click();
    const menu = page.getByRole("menu", { name: "Site overview options" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem")).toHaveCount(4);
    // The trigger is a toggle: clicking it again closes the menu, and a third
    // click reopens it for the command below.
    await page.getByTestId("enzyme-overview-popup").click();
    await expect(menu).toHaveCount(0);
    await page.getByTestId("enzyme-overview-popup").click();
    await expect(menu).toBeVisible();
    await expect(
      menu.getByRole("menuitem", { name: "Sort by Distance from Selection", exact: true }),
    ).toBeVisible();
    await expect(
      menu.getByRole("menuitem", { name: "Sort by Visibility", exact: true }),
    ).toBeVisible();
    await menu.getByRole("menuitem", { name: "Expand All", exact: true }).click();
    // Ten of the default fourteen cut pUC19, so ten rows carry fragments.
    await expect(page.getByTestId("enzyme-fragments-row")).toHaveCount(10);
    await page.getByTestId("enzyme-overview-popup").click();
    await page
      .getByRole("menu", { name: "Site overview options" })
      .getByRole("menuitem", { name: "Collapse All", exact: true })
      .click();
    await expect(page.getByTestId("enzyme-fragments-row")).toHaveCount(0);

    // Expanding EcoRI shows its science fragment bar: one circular fragment,
    // the whole 2,686 bp molecule linearized at the cut.
    const ecoRow = page.locator('[data-testid="enzyme-overview-row"][data-enzyme="EcoRI"]');
    await ecoRow.getByTestId("enzyme-overview-expand").click();
    await expect(ecoRow.getByTestId("enzyme-overview-expand")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await expect(page.getByTestId("enzyme-fragments-row")).toHaveCount(1);
    await expect(page.getByTestId("enzyme-fragments-summary")).toHaveText(
      "1 fragment: the circular molecule is linearized at the EcoRI cut.",
    );
    await expect(page.getByTestId("enzyme-fragment-size")).toHaveText("2,686 bp");
    const cutMark = page.getByTestId("enzyme-fragment-cut");
    await expect(cutMark).toHaveCount(1);
    await expect(cutMark).toHaveAttribute("data-cut", "397");
    await ecoRow.getByTestId("enzyme-overview-expand").click();
    await expect(page.getByTestId("enzyme-fragments-row")).toHaveCount(0);

    // A noncutter expands to a named empty state, never an invented fragment.
    const notRow = page.locator('[data-testid="enzyme-overview-row"][data-enzyme="NotI"]');
    await notRow.getByTestId("enzyme-overview-expand").click();
    await expect(page.getByTestId("enzyme-fragments-empty")).toHaveText(
      "No recognition sites, so there are no fragments to show.",
    );
    await notRow.getByTestId("enzyme-overview-expand").click();

    // The info control is keyboard reachable and reveals the science facts;
    // the biology the catalog does not model is a named absence.
    const info = ecoRow.getByTestId("enzyme-tooltip-trigger");
    await info.focus();
    await page.keyboard.press("Enter");
    await expect(info).toHaveAttribute("aria-expanded", "true");
    const panel = page.getByTestId("enzyme-tooltip-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("5' overhang");
    await expect(panel).toContainText("1 site");
    await expect(panel).toContainText("6 bp recognition site");
    await expect(panel).toContainText("GAATTC");
    await expect(panel).toContainText("cuts 1/5");
    await expect(page.getByTestId("enzyme-tooltip-cut")).toHaveCount(2);
    await expect(page.getByTestId("enzyme-tooltip-warning")).toHaveCount(3);
    await expect(page.getByTestId("enzyme-tooltip-warnings")).toContainText(
      "No Dam/Dcm/EcoKI methylation is declared",
    );
    await expect(page.getByTestId("enzyme-tooltip-warnings")).toContainText(
      "no star-activity data",
    );
    await expect(page.getByTestId("enzyme-tooltip-warnings")).toContainText(
      "no non-regenerating-site data",
    );
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("enzyme-tooltip-panel")).toHaveCount(0);

    // The eye control writes the shell's hidden-enzyme set: the row stays, the
    // footer counts the visible subset, and only the map labels change. The
    // map's label relaxer groups neighbouring enzymes, so the whole label text
    // is compared before and after rather than one name.
    await openView(page, "Map");
    await expect.poll(async () => mapLabelText(page)).not.toBe("");
    const labelsBefore = await mapLabelText(page);
    await openView(page, "Enzymes");
    const eye = ecoRow.getByTestId("enzyme-overview-visibility");
    await expect(eye).toBeEnabled();
    await expect(eye).toHaveAttribute("aria-pressed", "true");
    await expect(eye).toHaveAttribute("title", /Hide EcoRI on the map/);
    await eye.click();
    await expect(eye).toHaveAttribute("aria-pressed", "false");
    await expect(ecoRow).toHaveAttribute("data-hidden", "true");
    await expect(page.getByTestId("enzyme-overview-selection")).toHaveText(
      "13 of 14 selected enzymes visible",
    );
    await openView(page, "Map");
    await expect.poll(async () => mapLabelText(page)).not.toBe(labelsBefore);
    await expect.poll(async () => mapLabelText(page)).not.toContain("EcoRI");
    await openView(page, "Enzymes");
    await expect(ecoRow).toHaveAttribute("data-hidden", "true");

    // The Enzymes menu restores every selected enzyme's map label in one command.
    await chooseMenuItem(page, "Enzymes", /^Show All Enzymes/);
    await expect(page.getByTestId("enzyme-overview-selection")).toHaveText("14 selected enzymes");
    await openView(page, "Map");
    await expect.poll(async () => mapLabelText(page)).toBe(labelsBefore);
    await openView(page, "Enzymes");

    // A caret near the start of the molecule makes Distance from Selection
    // measurable: NdeI cuts at 185 and is nearest, so the sort cannot be the
    // enzyme-name fallback (BamHI).
    await openView(page, "Sequence");
    const line = page
      .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
      .first();
    await expect(line).toBeVisible();
    const box = await line.boundingBox();
    if (box === null) throw new Error("sequence line has no box");
    await page.mouse.click(box.x + 4, box.y + box.height / 2);
    await expect
      .poll(async () => (await page.getByTestId("info-selection-caret").textContent())?.trim())
      .not.toBe("absent");
    const caret = Number.parseInt(
      (await page.getByTestId("info-selection-caret").textContent())?.trim() ?? "",
      10,
    );
    expect(caret).toBeGreaterThanOrEqual(0);
    expect(caret).toBeLessThan(291);
    await openView(page, "Enzymes");
    await page.getByTestId("enzyme-overview-popup").click();
    await page
      .getByRole("menu", { name: "Site overview options" })
      .getByRole("menuitem", { name: "Sort by Distance from Selection", exact: true })
      .click();
    await expect(page.getByTestId("enzyme-overview-name").first()).toHaveText("NdeI");
    // A popup sort has no column arrow.
    await expect(sitesHeader).toHaveAttribute("aria-sort", "none");

    // Visibility sort keeps every enzyme visible, so the order is the name.
    await page.getByTestId("enzyme-overview-popup").click();
    await page
      .getByRole("menu", { name: "Site overview options" })
      .getByRole("menuitem", { name: "Sort by Visibility", exact: true })
      .click();
    await expect(overview.getByTestId("enzyme-overview-row")).toHaveCount(14);
    await expect(page.getByTestId("enzyme-overview-name").first()).toHaveText("BamHI");

    // A document edit invalidates the cached digest: the still-expanded EcoRI
    // row must show the linear molecule's two fragments, not the circular
    // molecule's cached single fragment.
    await ecoRow.getByTestId("enzyme-overview-expand").click();
    await expect(page.getByTestId("enzyme-fragments-summary")).toHaveText(
      "1 fragment: the circular molecule is linearized at the EcoRI cut.",
    );
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const topology = page
      .getByRole("menu", { name: "Edit menu" })
      .getByRole("menuitem", { name: /^Set Topology/ });
    await expect(topology).toHaveAttribute("data-availability", "available");
    await topology.click();
    const topologyDialog = page.getByTestId("set-topology-dialog");
    await topologyDialog.getByTestId("set-topology-linear").check();
    await topologyDialog.getByTestId("set-topology-submit").click();
    await expect(topologyDialog).toHaveCount(0);
    await expect(page.getByTestId("enzyme-fragments-summary")).toHaveText(
      "2 fragments for the linear document.",
    );
    await expect(page.getByTestId("enzyme-fragment-size")).toHaveText(["396 bp", "2,290 bp"]);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
