import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
 * G15a display view toggles over the production renderer.
 *
 * Each toggle is asserted through the render it controls, not through the
 * settings file: the map's own label texts, the sequence row's label layers, the
 * complement-strand row, and the cut-site ticks that must stay put when only
 * labels change. The same user-data directory is reused for a relaunch so
 * persistence is the real settings service.
 *
 * The committed annotation fixture has four features (joined and wrapped) and
 * two restriction sites from the adapter's default enzyme set, so one document
 * exercises every layer.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g15-view-toggles-e2e";
const ANNOTATED_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);
const LENGTH_BP = 240;
/** The fixture's four feature labels. */
const FEATURE_LABELS = ["rev join", "color feature", "wrap fwd", "wrap rev"] as const;
/** The default enzyme set cuts the fixture twice. */
const CUTSITE_LABELS = ["KpnI", "NdeI"] as const;
const MAP_LABELS_ON = [...FEATURE_LABELS, ...CUTSITE_LABELS].sort();

/** Match the shared fixture's documented window sizes. */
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
  const root = mkdtempSync(path.join(tmpdir(), "opengene-g15-"));
  const source = path.join(root, "annotated_preservation.gb");
  writeFileSync(source, readFileSync(ANNOTATED_FIXTURE));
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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await app.evaluate((_electron, openPath) => {
    const seam = (
      globalThis as typeof globalThis & {
        __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
      }
    ).__slapgeneTestSeam;
    if (seam === undefined) throw new Error("dialog seam is not published");
    seam.setNextOpenPath(openPath);
  }, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
  await expect(page.locator(".ove-surface--active")).toHaveCount(1);
}

async function openView(page: Page, name: "Map" | "Sequence" | "Linear"): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

function activeSurface(page: Page, panel: "map" | "sequence"): Locator {
  return page.locator(`.ove-surface--active[data-panel="${panel}"]`);
}

function mapLabels(page: Page): Locator {
  return activeSurface(page, "map").locator("text.veCircularViewLabelText");
}

function mapCutsiteTicks(page: Page): Locator {
  return activeSurface(page, "map").locator("g.veCutsite");
}

function sequenceFeatureLabels(page: Page): Locator {
  return activeSurface(page, "sequence").locator(".veRowViewLabelsContainer div.veFeatureLabel");
}

function sequenceCutsiteLabels(page: Page): Locator {
  return activeSurface(page, "sequence").locator(".veRowViewLabelsContainer div.veCutsiteLabel");
}

function complementStrand(page: Page): Locator {
  return activeSurface(page, "sequence").locator("text.ve-sequence-reverse");
}

function sequenceRows(page: Page): Locator {
  return activeSurface(page, "sequence").locator(".veRowItemSequenceContainer");
}

async function mapLabelTexts(page: Page): Promise<readonly string[]> {
  const texts = (await mapLabels(page).allTextContents())
    .map((text) => text.trim())
    .filter(Boolean);
  return [...texts].sort();
}

async function count(locator: Locator): Promise<number> {
  return locator.count();
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

interface SettingsFile {
  readonly schemaVersion: number;
  readonly settings: {
    readonly general: { readonly openFilesFullScreen: boolean };
    readonly display: {
      readonly showInfoPanel: boolean;
      readonly showFeatureLabels: boolean;
      readonly showCutsiteLabels: boolean;
      readonly showReverseStrand: boolean;
    };
  };
}

function settingsPath(workspace: Workspace): string {
  return path.join(workspace.userDataDir, "settings.json");
}

function readSettings(workspace: Workspace): SettingsFile {
  return JSON.parse(readFileSync(settingsPath(workspace), "utf8")) as SettingsFile;
}

interface Toggles {
  readonly showFeatureLabels: boolean;
  readonly showCutsiteLabels: boolean;
  readonly showReverseStrand: boolean;
}

async function saveToggles(
  page: Page,
  toggles: Partial<Toggles>,
  options: { readonly expectSaveEnabled?: boolean } = {},
): Promise<void> {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Preferences…" }).click();
  const dialog = page.getByTestId("preferences-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("preference-section-display").click();
  const inputs = {
    showFeatureLabels: dialog.getByTestId("preference-show-feature-labels"),
    showCutsiteLabels: dialog.getByTestId("preference-show-cutsite-labels"),
    showReverseStrand: dialog.getByTestId("preference-show-reverse-strand"),
  } as const;
  for (const [key, value] of Object.entries(toggles) as [keyof Toggles, boolean][]) {
    if (value) await inputs[key].check();
    else await inputs[key].uncheck();
  }
  const save = dialog.getByTestId("preferences-save");
  if (options.expectSaveEnabled === false) {
    await expect(save).toBeDisabled();
  } else {
    await expect(save).toBeEnabled();
    await save.click();
    await expect(dialog).toHaveCount(0);
  }
}

test("each view toggle changes its own layer and no document state", async () => {
  const workspace = createWorkspace();
  const bytesBefore = readFileSync(workspace.source);
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);

    // Defaults are today's render: both label groups and both strands.
    await expect(page.getByTestId("info-document-length")).toHaveText(`${String(LENGTH_BP)} bp`);
    await expect.poll(async () => mapLabelTexts(page)).toEqual(MAP_LABELS_ON);
    const defaultTicks = await count(mapCutsiteTicks(page));
    expect(defaultTicks).toBe(CUTSITE_LABELS.length);
    // A flat GenBank import has no v2 graph; every toggle must leave that
    // absent History state and the revision untouched.
    const historyBefore = await infoText(page, "info-document-history");
    expect(historyBefore).toBe("");

    // Feature labels only: restriction labels and every cut-site tick stay.
    await saveToggles(page, { showFeatureLabels: false });
    await expect.poll(async () => mapLabelTexts(page)).toEqual([...CUTSITE_LABELS].sort());
    expect(await count(mapCutsiteTicks(page))).toBe(defaultTicks);

    // Restriction labels too: no labels remain, the ticks are untouched.
    await saveToggles(page, { showCutsiteLabels: false });
    await expect.poll(async () => count(mapLabels(page))).toBe(0);
    expect(await count(mapCutsiteTicks(page))).toBe(defaultTicks);

    // The sequence row applies the same two groups; the complement strand is a
    // separate layer and stays drawn until its own toggle changes.
    await openView(page, "Sequence");
    await expect(sequenceFeatureLabels(page)).toHaveCount(0);
    await expect(sequenceCutsiteLabels(page)).toHaveCount(0);
    expect(await count(complementStrand(page))).toBeGreaterThan(0);
    expect(await count(sequenceRows(page))).toBeGreaterThan(0);

    await saveToggles(page, { showReverseStrand: false });
    await expect.poll(async () => count(complementStrand(page))).toBe(0);
    await expect(sequenceFeatureLabels(page)).toHaveCount(0);
    await expect(sequenceCutsiteLabels(page)).toHaveCount(0);

    // Restore the label groups only: the strand stays off, proving the three
    // toggles are independent.
    await saveToggles(page, { showFeatureLabels: true, showCutsiteLabels: true });
    await expect.poll(async () => count(sequenceFeatureLabels(page))).toBeGreaterThan(0);
    expect(await count(sequenceCutsiteLabels(page))).toBeGreaterThan(0);
    await expect(complementStrand(page)).toHaveCount(0);

    await saveToggles(page, { showReverseStrand: true });
    await expect.poll(async () => count(complementStrand(page))).toBeGreaterThan(0);
    await openView(page, "Map");
    await expect.poll(async () => mapLabelTexts(page)).toEqual(MAP_LABELS_ON);
    expect(await count(mapCutsiteTicks(page))).toBe(defaultTicks);

    // A view toggle is not a document change: residues, revision, History and
    // the saved bytes are untouched.
    await expect(page.getByTestId("info-document-revision")).toHaveText("0");
    await expect(page.getByTestId("info-document-history")).toHaveText(historyBefore);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
    await expect(page.getByTestId("info-document-length")).toHaveText(`${String(LENGTH_BP)} bp`);
    await expect(page.getByTestId("info-document-features")).toHaveText("4");
    expect(readFileSync(workspace.source).equals(bytesBefore)).toBe(true);
  } finally {
    await forceExit(app);
  }

  // The chosen values are in the real settings file, not renderer state.
  expect(readSettings(workspace).settings.display).toEqual({
    showInfoPanel: true,
    showFeatureLabels: true,
    showCutsiteLabels: true,
    showReverseStrand: true,
    appearance: "system",
  });

  // Persist a mix: feature labels and the complement strand off.
  let relaunch = await launch(workspace);
  try {
    await openFile(relaunch.page, relaunch.app, workspace.source);
    await saveToggles(relaunch.page, {
      showFeatureLabels: false,
      showReverseStrand: false,
    });
    expect(readSettings(workspace).settings.display).toEqual({
      showInfoPanel: true,
      showFeatureLabels: false,
      showCutsiteLabels: true,
      showReverseStrand: false,
      appearance: "system",
    });
  } finally {
    await forceExit(relaunch.app);
  }

  // The next launch applies the saved values before the dialog is ever opened.
  relaunch = await launch(workspace);
  try {
    await openFile(relaunch.page, relaunch.app, workspace.source);
    await expect.poll(async () => mapLabelTexts(relaunch.page)).toEqual([...CUTSITE_LABELS].sort());
    const ticks = await count(mapCutsiteTicks(relaunch.page));
    expect(ticks).toBe(CUTSITE_LABELS.length);
    await openView(relaunch.page, "Sequence");
    await expect(relaunch.page.locator(".ove-surface--active")).toHaveCount(1);
    await expect.poll(async () => count(sequenceCutsiteLabels(relaunch.page))).toBeGreaterThan(0);
    await expect(sequenceFeatureLabels(relaunch.page)).toHaveCount(0);
    await expect(complementStrand(relaunch.page)).toHaveCount(0);
    await expect(relaunch.page.getByTestId("info-document-revision")).toHaveText("0");
    await expect(relaunch.page.getByTestId("info-document-history")).toHaveText("");
    await expect(relaunch.page.getByTestId("info-document-dirty")).toHaveText("saved");
    expect(readFileSync(workspace.source).equals(bytesBefore)).toBe(true);
  } finally {
    await forceExit(relaunch.app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("a view toggle keeps a joined selection's extra layers", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    // Select the fixture's two-segment feature through a real search hit. A
    // joined selection has no single OVE pair, so the adapter draws one
    // additional selection layer per span beside the primary pair.
    await page.keyboard.press("Control+f");
    await expect(page.getByTestId("find-bar")).toBeVisible();
    await page.getByTestId("find-input").fill("rev join");
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
    await page.getByTestId("find-close").click();
    await expect(page.getByTestId("find-bar")).toHaveCount(0);
    await openView(page, "Map");
    await expect(activeSurface(page, "map").locator(".veCircularView")).toBeVisible();
    const selectionLayers = (): Locator => activeSurface(page, "map").locator(".veSelectionLayer");
    await expect.poll((): Promise<number> => selectionLayers().count()).toBe(2);

    // A label toggle is a view change only: both selection arcs stay drawn.
    await saveToggles(page, { showFeatureLabels: false });
    await expect.poll(async () => mapLabelTexts(page)).toEqual([...CUTSITE_LABELS].sort());
    expect(await selectionLayers().count()).toBe(2);
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("the dialog shows today's defaults and cannot rewrite them unchanged", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await page.getByRole("menuitem", { name: "Preferences…" }).click();
    const dialog = page.getByTestId("preferences-dialog");
    await dialog.getByTestId("preference-section-display").click();
    await expect(dialog.getByTestId("preference-show-feature-labels")).toBeChecked();
    await expect(dialog.getByTestId("preference-show-cutsite-labels")).toBeChecked();
    await expect(dialog.getByTestId("preference-show-reverse-strand")).toBeChecked();
    // Opening and leaving the dialog writes nothing.
    await expect(dialog.getByTestId("preferences-save")).toBeDisabled();
    await expect(page.getByTestId("info-document-revision")).toHaveText("0");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
