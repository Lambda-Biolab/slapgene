import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { forceExit } from "./force-exit";

/**
 * R7c global search, preferences and tab preview E2E.
 *
 * Everything drives the production Electron renderer, the real main-process
 * settings file and the real core authority. The only seam is the documented
 * main-process dialog path provider for open-file dialogs.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r7c-search-preferences-e2e";
const GENBANK_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);
const FEATURE_NAME = "wrap fwd";
const MOTIF = "GGAGCCAAGTT";
const MOTIF_START = 69;
const MOTIF_END = 80;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly firstTarget: string;
  readonly secondTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r7c-"));
  const fixture = readFileSync(GENBANK_FIXTURE, "utf8");
  const firstTarget = path.join(root, "first_vector.gb");
  const secondTarget = path.join(root, "second_vector.gb");
  writeFileSync(firstTarget, fixture.replaceAll("annotated_preservation", "first_vector"), "utf8");
  writeFileSync(
    secondTarget,
    fixture.replaceAll("annotated_preservation", "second_vector"),
    "utf8",
  );
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    firstTarget,
    secondTarget,
  };
}

function removeWorkspace(workspace: Workspace): void {
  rmSync(workspace.root, { recursive: true, force: true });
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

async function launch(
  workspace: Workspace,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
}

async function openTwoDocuments(
  page: Page,
  app: ElectronApplication,
  workspace: Workspace,
): Promise<void> {
  await openFile(page, app, workspace.firstTarget);
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
  await openFile(page, app, workspace.secondTarget);
  await expect(page.getByTestId("document-tab")).toHaveCount(2);
  await expect(
    page.getByTestId("document-tab").filter({ hasText: "second_vector" }),
  ).toHaveAttribute("aria-selected", "true");
}

function documentTab(page: Page, name: string) {
  return page.getByTestId("document-tab").filter({ hasText: name });
}

async function openFindFromMenu(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Find…" }).click();
  await expect(page.getByTestId("find-bar")).toBeVisible();
  await expect(page.getByTestId("find-input")).toBeFocused();
}

async function openFindModeFromMenu(page: Page, label: string): Promise<void> {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: label }).click();
  await expect(page.getByTestId("find-bar")).toBeVisible();
  await expect(page.getByTestId("find-input")).toBeFocused();
}

async function closeFind(page: Page): Promise<void> {
  await page.getByTestId("find-close").click();
  await expect(page.getByTestId("find-bar")).toHaveCount(0);
}

/** One mounted surface's drawn Find layers. */
function matchLayers(page: Page, panel: "map" | "sequence") {
  return page.locator(`[data-testid="ove-surface-${panel}"] .find-color--match`);
}

async function openPreferencesFromMenu(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Preferences…" }).click();
  await expect(page.getByTestId("preferences-dialog")).toBeVisible();
}

function settingsPath(workspace: Workspace): string {
  return path.join(workspace.userDataDir, "settings.json");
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
    readonly assembly: {
      readonly targetTmCelsius: number;
      readonly overlapTmTarget: number;
      readonly overlapMode: string;
      readonly phosphorylate5Prime: boolean;
      readonly keepOpenAfterAssemble: boolean;
    };
    readonly goldenGate: {
      readonly enabledEnzymes: readonly string[];
      readonly defaultEnzyme: string;
      readonly chooseSetWhenSimulating: boolean;
    };
  };
}

function readSettings(workspace: Workspace): SettingsFile {
  return JSON.parse(readFileSync(settingsPath(workspace), "utf8")) as SettingsFile;
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

test("finds a feature, a motif and an enzyme in the active document without mutation", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openTwoDocuments(page, app, workspace);

    // Menu entry and shortcut both open the same inline bar. It searches only
    // the active document, so the two open copies of the fixture do not double
    // every count.
    await openFindFromMenu(page);
    await expect(page.getByTestId("find-count")).toHaveText("No matches");
    await page.getByTestId("find-input").fill(FEATURE_NAME);
    await expect(page.getByTestId("find-count")).toHaveText("1 of 1");
    await expect(page.getByTestId("info-selection-spans")).toHaveText("2");
    const featureSelection = await infoText(page, "info-selection-list");
    expect(featureSelection).toContain("range 200–240");
    expect(featureSelection).toContain("range 0–10");
    expect(await infoText(page, "info-document-revision")).toBe("0");
    expect(await infoText(page, "info-document-dirty")).toBe("saved");
    // The same layers reach both mounted views; switch to each in turn to prove
    // they paint there and survive the panel switch.
    const views = page.getByRole("tablist", { name: "Document views" });
    await views.getByRole("tab", { name: "Map", exact: true }).click();
    await expect(matchLayers(page, "map").first()).toBeVisible();
    await views.getByRole("tab", { name: "Sequence", exact: true }).click();
    await expect(matchLayers(page, "sequence").first()).toBeVisible();

    // The active match is the core selection: typing the motif selects its
    // exact span and reveals it in the mounted views.
    await page.getByTestId("find-input").fill(MOTIF);
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    expect(await infoText(page, "info-selection-list")).toContain(
      `range ${String(MOTIF_START)}–${String(MOTIF_END)}`,
    );
    expect(await infoText(page, "info-selection-length")).toBe("11");
    expect(await infoText(page, "info-document-revision")).toBe("0");
    expect(await infoText(page, "info-document-dirty")).toBe("saved");

    // No-result and non-motif states explain themselves and leave nothing drawn.
    await page.getByTestId("find-input").fill("ZZZZZZ");
    await expect(page.getByTestId("find-count")).toHaveText("No matches");
    await expect(page.getByTestId("find-text-only")).toBeVisible();
    await expect(page.getByTestId("find-status")).toContainText(
      "No features, primers, enzymes or motifs",
    );
    await expect(matchLayers(page, "sequence")).toHaveCount(0);

    // A catalog enzyme name counts its real sites; Next and Previous step the
    // selection between them without editing the document.
    await page.getByTestId("find-input").fill("MluCI");
    await expect(page.getByTestId("find-count")).toHaveText("1 of 2");
    const firstEnzymeSelection = await infoText(page, "info-selection-list");
    await page.getByTestId("find-next").click();
    await expect(page.getByTestId("find-count")).toHaveText("2 of 2");
    const secondEnzymeSelection = await infoText(page, "info-selection-list");
    expect(secondEnzymeSelection).not.toBe(firstEnzymeSelection);
    await page.getByTestId("find-previous").click();
    await expect(page.getByTestId("find-count")).toHaveText("1 of 2");
    expect(await infoText(page, "info-selection-list")).toBe(firstEnzymeSelection);
    expect(await infoText(page, "info-document-revision")).toBe("0");

    await page.getByTestId("find-input").fill("EcoRI");
    await expect(page.getByTestId("find-count")).toHaveText("No matches");
    await expect(page.getByTestId("find-status")).toContainText("match");

    // Escape and the close button both hide the bar and clear its layers.
    await page.getByTestId("find-input").fill(MOTIF);
    await expect(matchLayers(page, "sequence").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("find-bar")).toHaveCount(0);
    await expect(matchLayers(page, "sequence")).toHaveCount(0);
    await expect(matchLayers(page, "map")).toHaveCount(0);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("finds a translated peptide and a tolerant similar-DNA hit in their own modes", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openTwoDocuments(page, app, workspace);
    await openFindFromMenu(page);

    // Protein mode translates all frames of the DNA document and reports the
    // peptide span; selecting the hit writes the core selection only.
    await page.getByTestId("find-mode").selectOption("protein");
    await page.getByTestId("find-input").fill("MLIHRK");
    await expect(page.getByTestId("find-count")).toHaveText("1 of 1");
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    expect(await infoText(page, "info-selection-list")).toContain("range 0–18");
    expect(await infoText(page, "info-document-revision")).toBe("0");
    expect(await infoText(page, "info-document-dirty")).toBe("saved");

    // Similar-DNA mode exposes the tolerance controls and finds the one-mismatch
    // copy of the query inside the allowed budget.
    await page.getByTestId("find-mode").selectOption("similar");
    await expect(page.getByTestId("find-tolerance")).toBeVisible();
    await page.getByTestId("find-tolerance-mode").selectOption("gap");
    await page.getByTestId("find-tolerance-frequency").selectOption("11");
    await page.getByTestId("find-input").fill("GGAGCCAAGTA");
    await expect(page.getByTestId("find-count")).toContainText("of");
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    expect(await infoText(page, "info-selection-list")).toContain("range 69–80");
    expect(await infoText(page, "info-document-revision")).toBe("0");

    // A protein query with a stop symbol is refused by name and searches nothing.
    await page.getByTestId("find-mode").selectOption("protein");
    await page.getByTestId("find-input").fill("MK*");
    await expect(page.getByTestId("find-refusal")).toContainText('stop symbol "*"');
    await expect(page.getByTestId("find-count")).toHaveText("No matches");
    await expect(matchLayers(page, "sequence")).toHaveCount(0);
    await closeFind(page);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("opens the protein and similar Find modes from Edit at both window sizes", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openTwoDocuments(page, app, workspace);

    for (const [width, height] of [
      [960, 640],
      [1600, 1000],
    ] as const) {
      await app.evaluate(
        ({ BrowserWindow }, size) => {
          BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
        },
        { width, height },
      );

      // Edit > Find Protein Sequence… preselects the translated mode and its
      // documented prompt; the hit still writes only the selection.
      await openFindModeFromMenu(page, "Find Protein Sequence…");
      await expect(page.getByTestId("find-mode")).toHaveValue("protein");
      await expect(
        page.getByRole("searchbox", { name: "Find protein sequence:", exact: true }),
      ).toBeFocused();
      await page.getByTestId("find-input").fill("MLIHRK");
      await expect(page.getByTestId("find-count")).toHaveText("1 of 1");
      await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
      expect(await infoText(page, "info-selection-list")).toContain("range 0–18");
      expect(await infoText(page, "info-document-revision")).toBe("0");
      await closeFind(page);

      // Edit > Find Similar DNA Sequences… preselects the tolerant mode; one
      // mismatch inside the allowed budget still finds the expected position.
      await openFindModeFromMenu(page, "Find Similar DNA Sequences…");
      await expect(page.getByTestId("find-mode")).toHaveValue("similar");
      await expect(
        page.getByRole("searchbox", { name: "Find similar DNA sequences:", exact: true }),
      ).toBeFocused();
      await expect(page.getByTestId("find-tolerance")).toBeVisible();
      await page.getByTestId("find-tolerance-frequency").selectOption("11");
      await page.getByTestId("find-input").fill("GGAGCCAAGTA");
      await expect(page.getByTestId("find-count")).toContainText("of");
      expect(await infoText(page, "info-selection-list")).toContain("range 69–80");
      await closeFind(page);

      // Ctrl+F opens the existing name-or-sequence mode and focuses the bar.
      await page.keyboard.press("Control+f");
      await expect(page.getByTestId("find-bar")).toBeVisible();
      await expect(page.getByTestId("find-mode")).toHaveValue("any");
      await expect(page.getByTestId("find-input")).toBeFocused();
      await page.getByTestId("find-input").fill("MluCI");
      await expect(page.getByTestId("find-count")).toHaveText("1 of 2");
      await closeFind(page);
    }
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("persists preferences across relaunch, applies the Info panel default and never persists an Unavailable preference", async () => {
  const workspace = createWorkspace();
  let first = await launch(workspace);
  try {
    await openTwoDocuments(first.page, first.app, workspace);
    await expect(first.page.getByRole("complementary", { name: "Info" })).toBeVisible();

    await openPreferencesFromMenu(first.page);
    const dialog = first.page.getByTestId("preferences-dialog");
    await expect(dialog.getByTestId("preference-section-general")).toBeVisible();
    await expect(dialog.getByTestId("preference-section-display")).toBeVisible();
    await expect(dialog.getByTestId("preference-section-enzymes")).toBeVisible();

    await dialog.getByTestId("preference-open-files-full-screen").check();
    await dialog.getByTestId("preference-section-display").click();
    const infoPreference = dialog.getByTestId("preference-show-info-panel");
    await expect(infoPreference).toBeChecked();
    await infoPreference.uncheck();

    await dialog.getByTestId("preference-section-enzymes").click();
    await expect(dialog.getByTestId("preference-unavailable")).toHaveCount(4);
    await expect(dialog.getByRole("tabpanel").getByRole("checkbox")).toHaveCount(0);
    const enzymeRow = dialog.getByTestId("preference-unavailable").filter({
      hasText: "Default Enzyme Set",
    });
    await expect(enzymeRow).toContainText("Unavailable");
    await expect(enzymeRow).toContainText("R5b");
    await enzymeRow.click();

    await dialog.getByTestId("preferences-save").click();
    await expect(dialog).toHaveCount(0);
    await expect(first.page.getByRole("complementary", { name: "Info" })).toHaveCount(0);
    await expect.poll(() => existsSync(settingsPath(workspace))).toBe(true);
    const saved = readSettings(workspace);
    expect(saved.schemaVersion).toBe(1);
    expect(saved.settings.general.openFilesFullScreen).toBe(true);
    expect(saved.settings.display).toEqual({
      showInfoPanel: false,
      showFeatureLabels: true,
      showCutsiteLabels: true,
      showReverseStrand: true,
      appearance: "system",
    });
    expect(Object.keys(saved.settings)).toEqual([
      "general",
      "display",
      "enzymeSets",
      "hybridization",
      "assembly",
      "goldenGate",
    ]);
    expect(Object.keys(saved.settings.general)).toEqual(["openFilesFullScreen"]);
    expect(Object.keys(saved.settings.display)).toEqual([
      "showInfoPanel",
      "showFeatureLabels",
      "showCutsiteLabels",
      "showReverseStrand",
      "appearance",
    ]);
    expect(saved.settings.enzymeSets).toEqual({ userSets: [] });
    expect(saved.settings.hybridization).toEqual({
      smallTemplatePolicy: {
        mismatchPolicy: "exact",
        minimumAnnealedBases: 8,
        minimumTmCelsius: 10,
      },
      largeTemplatePolicy: {
        mismatchPolicy: "exact",
        minimumAnnealedBases: 8,
        minimumTmCelsius: 10,
      },
      largeTemplateThresholdBases: 1500,
    });
    expect(saved.settings.assembly).toEqual({
      targetTmCelsius: 60,
      overlapTmTarget: 50,
      overlapMode: "tm",
      phosphorylate5Prime: false,
      keepOpenAfterAssemble: false,
      // GU1: the additive editable-overlap request, written with its defaults.
      fixedOverlapLength: 40,
      overlapLengthMin: 15,
      overlapLengthMax: 25,
      overlapLengthTarget: 20,
    });
    expect(saved.settings.goldenGate).toEqual({
      enabledEnzymes: [
        "BbsI",
        "BfuAI",
        "BsaI",
        "BsmBI",
        "BspQI",
        "BtgZI",
        "Esp3I",
        "PaqCI",
        "SapI",
      ],
      defaultEnzyme: "BsaI",
      chooseSetWhenSimulating: true,
    });
  } finally {
    await forceExit(first.app);
  }

  first = await launch(workspace);
  try {
    // The saved defaults apply before any document is opened: the Info panel
    // stays hidden and the main-process window opens full screen.
    await expect(first.page.getByRole("complementary", { name: "Info" })).toHaveCount(0);
    await expect
      .poll(() =>
        first.app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows()[0];
          return window?.isFullScreen() ?? false;
        }),
      )
      .toBe(true);
    await openPreferencesFromMenu(first.page);
    const dialog = first.page.getByTestId("preferences-dialog");
    await dialog.getByTestId("preference-section-display").click();
    await expect(dialog.getByTestId("preference-show-info-panel")).not.toBeChecked();
    await dialog.getByTestId("preference-section-general").click();
    await expect(dialog.getByTestId("preference-open-files-full-screen")).toBeChecked();
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await forceExit(first.app);
    removeWorkspace(workspace);
  }
});

test("shows tab preview on hover and keyboard focus without changing the active document or stealing focus", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openTwoDocuments(page, app, workspace);
    await expect(documentTab(page, "second_vector")).toHaveAttribute("aria-selected", "true");
    await page.mouse.move(600, 500);

    // Pointer: hover the non-active tab; the preview appears but the active
    // document does not change.
    await documentTab(page, "first_vector").hover();
    const preview = page.getByTestId("document-tab-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toContainText("first_vector");
    await expect(page.getByTestId("tab-preview-topology")).toHaveText("circular");
    await expect(page.getByTestId("tab-preview-length")).toHaveText("240 bp");
    await expect(page.getByTestId("tab-preview-features")).toHaveText("4");
    await expect(page.getByTestId("tab-preview-primers")).toHaveText("0");
    await expect(documentTab(page, "second_vector")).toHaveAttribute("aria-selected", "true");
    await page.mouse.move(600, 500);
    await expect(preview).toHaveCount(0);

    // Keyboard: tab focus shows the same non-modal preview. Escape dismisses
    // the preview and focus stays on the tab.
    await documentTab(page, "second_vector").focus();
    await expect(preview).toBeVisible();
    await expect(documentTab(page, "second_vector")).toBeFocused();
    await expect(documentTab(page, "second_vector")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);
    await expect(documentTab(page, "second_vector")).toBeFocused();
    await expect(documentTab(page, "second_vector")).toHaveAttribute("aria-selected", "true");
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("keeps search, preferences and tab preview reachable at the minimum and large windows", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openTwoDocuments(page, app, workspace);

    for (const [width, height] of [
      [960, 640],
      [1600, 1000],
    ] as const) {
      await app.evaluate(
        ({ BrowserWindow }, size) => {
          BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
        },
        { width, height },
      );
      const viewport = await page.evaluate(() => ({
        width: window.innerWidth,
        height: window.innerHeight,
      }));
      expect(viewport.width).toBeLessThanOrEqual(width);
      expect(viewport.height).toBeLessThanOrEqual(height);

      await openFindFromMenu(page);
      const findBar = page.getByTestId("find-bar");
      await expect(findBar).toBeVisible();
      await page.getByTestId("find-input").fill(MOTIF);
      await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
      expect(await infoText(page, "info-selection-list")).toContain(
        `range ${String(MOTIF_START)}–${String(MOTIF_END)}`,
      );
      const findBox = await findBar.boundingBox();
      expect(findBox).not.toBeNull();
      if (findBox !== null) {
        expect(findBox.x).toBeGreaterThanOrEqual(0);
        expect(findBox.y).toBeGreaterThanOrEqual(0);
        expect(findBox.x + findBox.width).toBeLessThanOrEqual(viewport.width);
        expect(findBox.y + findBox.height).toBeLessThanOrEqual(viewport.height);
      }
      await closeFind(page);

      await openPreferencesFromMenu(page);
      const preferences = page.getByTestId("preferences-dialog");
      await expect(preferences).toBeVisible();
      await expect(preferences.getByTestId("preference-section-enzymes")).toBeVisible();
      const preferencesBox = await preferences.boundingBox();
      expect(preferencesBox).not.toBeNull();
      if (preferencesBox !== null) {
        expect(preferencesBox.x).toBeGreaterThanOrEqual(0);
        expect(preferencesBox.y).toBeGreaterThanOrEqual(0);
        expect(preferencesBox.x + preferencesBox.width).toBeLessThanOrEqual(viewport.width);
        expect(preferencesBox.y + preferencesBox.height).toBeLessThanOrEqual(viewport.height);
      }
      await preferences.getByRole("button", { name: "Cancel", exact: true }).click();

      await documentTab(page, "first_vector").hover();
      await expect(page.getByTestId("document-tab-preview")).toBeVisible();
      await page.mouse.move(width / 2, height / 2);
      await expect(page.getByTestId("document-tab-preview")).toHaveCount(0);
    }
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});
