import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  applyThemeContract,
  assertTheme,
  capture,
  chooseMenuItem,
  computedStyle,
  createWorkspace,
  documentFacts,
  emulateOsAppearance,
  EVIDENCE_DIR,
  launch,
  lightPatches,
  luminance,
  openFile,
  openPreferences,
  openView,
  osResolvedTheme,
  parseColour,
  readStoredSettings,
  removeWorkspace,
  resetConditions,
  setPreference,
  settleSystemTheme,
  themeState,
  viewScrollState,
  writeEvidenceJson,
  type LaunchedApp,
} from "./theme-qa-harness";
import { forceExit } from "./force-exit";

/**
 * Track C2: independent light/dark screenshot matrix plus the behavioural gates.
 *
 * The matrix walks every surface named in the packet once at 1600x1000 (the
 * display clamps it; each capture records the true inner size). The theme is
 * applied through the real Preferences path at the start of the test, then
 * flipped with the frozen DOM contract for each pair, which is exactly what the
 * runtime does; consequently a theme flip never dismisses the open dialog, and
 * that continuity is asserted rather than assumed.
 *
 * Gates 1-4 live here: persistence across relaunch, System following an OS
 * change, explicit override, toggle continuity with data integrity, and the
 * modal/portal dark-surface sweep.
 */
test.describe.configure({ timeout: 900_000 });

const FRESH = "none — new install, no document";
const CIRCULAR = "annotated_preservation.gb (2686 bp, circular, annotated)";
const LINEAR = "annotated_linear.gb (240 bp, linear)";

const ASM_A = "GGGGAAAACCCCTTTTGGGG" + "CTAG" + "ACGTACGTACGTACGTACGT";
const ASM_B = "ACGTACGTACGTACGTACGT" + "TCAAGG" + "GGGGAAAACCCCTTTTGGGG";

/** Opaque light patches found per dark capture (gate 4 evidence). */
const darkSurfaceScans: Record<string, readonly unknown[]> = {};

/** The dialog must be dark in dark mode, not merely present. */
async function expectDarkSurface(locator: Locator, label: string): Promise<void> {
  await expect(locator).toBeVisible();
  const background = await computedStyle(locator, "background-color");
  expect(
    luminance(parseColour(background)),
    `${label} background ${background} must be a dark surface`,
  ).toBeLessThan(0.2);
}

/**
 * Capture one surface in both themes, asserting the contract before each image
 * and that the dark frame has no opaque light patch anywhere in the document.
 */
async function capturePair(
  page: Page,
  app: LaunchedApp["app"],
  surface: string,
  fixture: string,
  assertDark?: (page: Page) => Promise<void>,
): Promise<void> {
  await capture(page, app, surface, "light", fixture);
  await applyThemeContract(page, "dark");
  await assertTheme(page, "dark");
  if (assertDark !== undefined) await assertDark(page);
  const patches = await lightPatches(page);
  darkSurfaceScans[surface] = patches;
  const condition = await capture(page, app, surface, "dark", fixture);
  expect(patches, `${surface}: no opaque light patches in the dark theme`).toEqual([]);
  expect(
    luminance(parseColour(condition.bodyBackground)),
    `${surface}: body must paint a dark surface in dark mode`,
  ).toBeLessThan(0.2);
  await applyThemeContract(page, "light");
  await assertTheme(page, "light");
}

/**
 * The 6x6 wrap-rev callout swatch is the fixture's recorded feature colour
 * (#99aabb), a biological annotation in the map legend rather than a dark
 * surface leak. Assert its colour and label semantics in dark mode, then let
 * the generic scan skip only that data swatch.
 */
async function assertHistoryCalloutSwatch(page: Page): Promise<void> {
  const callout = page
    .getByTestId("history-map-callouts")
    .locator('li[data-callout-label="wrap rev"]');
  // The first edit records both the Initial root and its current child, each
  // with the same wrap-rev feature callout.
  await expect(callout).toHaveCount(2);
  const currentCallout = callout.first();
  await expect(currentCallout).toHaveAttribute("data-callout-kind", "feature");
  await expect(currentCallout).toHaveAttribute("title", "misc_feature feature wrap rev (reverse)");
  await expect(currentCallout).toContainText("wrap rev");
  const swatch = currentCallout.locator('span[aria-hidden="true"]');
  await expect(swatch).toHaveCount(1);
  await expect(swatch).toHaveCSS("background-color", "rgb(153, 170, 187)");
  await expect(swatch).toHaveCSS("width", "6px");
  await expect(swatch).toHaveCSS("height", "6px");
}

/** Screenshot a modal/portal in both themes without dismissing it. */
async function captureModalPair(
  page: Page,
  app: LaunchedApp["app"],
  modal: Locator,
  surface: string,
  fixture: string,
): Promise<void> {
  await capture(page, app, surface, "light", fixture);
  await applyThemeContract(page, "dark");
  await expect(modal, `${surface} stays open across the theme flip`).toBeVisible();
  await expectDarkSurface(modal, surface);
  const patches = await lightPatches(page);
  darkSurfaceScans[surface] = patches;
  await capture(page, app, surface, "dark", fixture);
  expect(patches, `${surface}: no opaque light patches in the dark theme`).toEqual([]);
  await applyThemeContract(page, "light");
  await expect(modal, `${surface} stays open across the return flip`).toBeVisible();
}

async function createDnaDocument(
  page: Page,
  name: string,
  residues: string,
  topology: "linear" | "circular",
  expectedTabs: number,
): Promise<void> {
  await chooseMenuItem(page, "File", /^New DNA or RNA File/);
  const dialog = page.getByTestId("new-document-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("new-document-name").fill(name);
  await dialog.getByTestId("new-document-topology").selectOption(topology);
  await dialog.getByTestId("new-document-sequence").fill(residues);
  await dialog.getByTestId("new-document-create").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

function activeMap(page: Page): Locator {
  return page.locator('.ove-surface--active[data-panel="map"]');
}

function activeSequence(page: Page): Locator {
  return page.locator('.ove-surface--active[data-panel="sequence"]');
}

async function recordHistoryThemeEvent(page: Page): Promise<void> {
  await chooseMenuItem(page, "Enzymes", /^Edit Methylation/);
  const dialog = page.getByTestId("methylation-dialog");
  await dialog.getByTestId("methylation-dam").check();
  await dialog.getByTestId("methylation-apply").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("info-document-history")).toHaveText("2");
}

test("captures the light/dark matrix for every packet surface", async () => {
  resetConditions();
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await setPreference(page, app, "light");

    // ---- main shell (no document) --------------------------------------
    await capturePair(page, app, "main-shell", FRESH);

    // ---- circular map, sequence, enzyme table, History -----------------
    await openFile(page, app, workspace.circular);
    await expect(activeMap(page).locator(".veCircularView")).toBeVisible();
    await capturePair(page, app, "circular-map", CIRCULAR);

    await openView(page, "Sequence");
    await expect(activeSequence(page).locator(".veRowView")).toBeVisible();
    await capturePair(page, app, "sequence-view", CIRCULAR);

    await openView(page, "Enzymes");
    await expect(
      page.getByTestId("enzymes-table").getByTestId("enzymes-table-row").first(),
    ).toBeVisible();
    await capturePair(page, app, "enzyme-table", CIRCULAR);

    // Flat GenBank imports have no History graph until their first mutation.
    await recordHistoryThemeEvent(page);
    await openView(page, "History");
    await expect(page.getByTestId("history-table")).toBeVisible();
    await capturePair(page, app, "history", CIRCULAR);
    await page.getByTestId("history-mode-toggle").click();
    await expect(page.getByTestId("history-graph")).toBeVisible();
    await capturePair(page, app, "history-graph", CIRCULAR, assertHistoryCalloutSwatch);
    await page.getByTestId("history-mode-toggle").click();
    await expect(page.getByTestId("history-table")).toBeVisible();

    // ---- feature editor dialog -----------------------------------------
    await chooseMenuItem(page, "Edit", /^Select All/);
    await chooseMenuItem(page, "Features", "Add Feature…");
    const featureDialog = page.getByTestId("feature-edit-dialog");
    await expect(featureDialog).toBeVisible();
    await captureModalPair(page, app, featureDialog, "feature-editor", CIRCULAR);
    await page.keyboard.press("Escape");
    await expect(featureDialog).toHaveCount(0);

    // ---- tooltip (document tab preview) --------------------------------
    // Focus is the documented keyboard preview path and does not depend on the
    // dialog backdrop having left the pointer's hit-test path.
    await page.getByTestId("document-tab").first().focus();
    const tooltip = page.getByTestId("document-tab-preview");
    await expect(tooltip).toBeVisible();
    await capture(page, app, "tooltip", "light", CIRCULAR);
    await applyThemeContract(page, "dark");
    await expect(tooltip).toBeVisible();
    await expectDarkSurface(tooltip, "tooltip");
    const tooltipPatches = await lightPatches(page);
    darkSurfaceScans["tooltip"] = tooltipPatches;
    await capture(page, app, "tooltip", "dark", CIRCULAR);
    expect(tooltipPatches, "tooltip: no light patches in dark").toEqual([]);
    await applyThemeContract(page, "light");
    await page.mouse.move(5, 5);
    await expect(tooltip).toHaveCount(0);

    // ---- context menu over a feature row -------------------------------
    await openView(page, "Features");
    const featureRow = page.getByTestId("features-table").getByTestId("features-table-row").first();
    await expect(featureRow).toBeVisible();
    await featureRow.click({ button: "right" });
    const rowMenu = page.getByRole("menu", { name: "Feature row actions" });
    await expect(rowMenu).toBeVisible();
    await capture(page, app, "context-menu", "light", CIRCULAR);
    await applyThemeContract(page, "dark");
    await expect(rowMenu).toBeVisible();
    await expectDarkSurface(rowMenu, "context-menu");
    const menuPatches = await lightPatches(page);
    darkSurfaceScans["context-menu"] = menuPatches;
    await capture(page, app, "context-menu", "dark", CIRCULAR);
    expect(menuPatches, "context-menu: no light patches in dark").toEqual([]);
    await applyThemeContract(page, "light");
    await page.keyboard.press("Escape");
    await expect(rowMenu).toHaveCount(0);

    // ---- OVE portal context menu (Blueprint, rendered into body) -------
    await openView(page, "Map");
    const circular = activeMap(page).locator(".veCircularView");
    const circularBox = await circular.boundingBox();
    if (circularBox === null) throw new Error("circular map has no box");
    await page.mouse.click(circularBox.x + circularBox.width / 2, circularBox.y + 12, {
      button: "right",
    });
    const portalMenu = page.locator(".bp3-menu").first();
    await expect(portalMenu).toBeVisible();
    await capture(page, app, "ove-context-menu", "light", CIRCULAR);
    await applyThemeContract(page, "dark");
    await expect(portalMenu).toBeVisible();
    await expectDarkSurface(portalMenu, "ove-context-menu");
    const portalPatches = await lightPatches(page);
    darkSurfaceScans["ove-context-menu"] = portalPatches;
    await capture(page, app, "ove-context-menu", "dark", CIRCULAR);
    expect(portalPatches, "ove-context-menu: no light patches in dark").toEqual([]);
    await applyThemeContract(page, "light");
    await page.keyboard.press("Escape");
    await expect(portalMenu).toHaveCount(0);

    // ---- linear map ----------------------------------------------------
    await openFile(page, app, workspace.linear);
    await openView(page, "Map");
    await page
      .getByTestId("plasmid-view-controls")
      .getByRole("radio", { name: "Linear map" })
      .click();
    await expect(activeMap(page).locator(".veLinearView")).toBeVisible();
    await capturePair(page, app, "linear-map", LINEAR);
    await page
      .getByTestId("plasmid-view-controls")
      .getByRole("radio", { name: "Circular map" })
      .click();
    await expect(activeMap(page).locator(".veCircularView")).toBeVisible();

    // ---- primer design -------------------------------------------------
    await openView(page, "Map");
    await chooseMenuItem(page, "Edit", /^Select All/);
    await chooseMenuItem(page, "Tools", /^Design PCR Primers/);
    const primerDialog = page.getByTestId("primer-design-dialog");
    await expect(primerDialog).toBeVisible();
    await captureModalPair(page, app, primerDialog, "primer-design", LINEAR);
    await page.keyboard.press("Escape");
    await expect(primerDialog).toHaveCount(0);

    // ---- Gibson assembly: Vector, Fragments, Product -------------------
    await createDnaDocument(page, "ASM_A", ASM_A, "linear", 3);
    await createDnaDocument(page, "ASM_B", ASM_B, "linear", 4);
    await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
    const actions = page.getByRole("menu", { name: "Actions menu" });
    await expect(actions).toBeVisible();
    await actions.getByRole("menuitem", { name: "Gibson Assembly®", exact: true }).click();
    await page
      .getByRole("menu", { name: "Gibson Assembly®" })
      .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
      .click();
    const assembly = page.getByTestId("assembly-dialog");
    await expect(assembly).toBeVisible();
    await expect(assembly.getByTestId("assembly-tab-vector")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await captureModalPair(page, app, assembly, "assembly-vector", "ASM_A (44 bp) + ASM_B (46 bp)");
    await assembly.getByTestId("assembly-tab-fragments").click();
    await assembly.getByTestId("assembly-add-document").click();
    await expect(assembly.getByTestId("assembly-row-0")).toBeVisible();
    await captureModalPair(
      page,
      app,
      assembly,
      "assembly-fragments",
      "ASM_A + ASM_B, one fragment row",
    );
    await assembly.getByTestId("assembly-tab-product").click();
    // The plan computes itself, so the Product tab shows the answer directly;
    // the idle hint is only for a plan that has not been expressed yet.
    await expect(assembly.getByTestId("assembly-readiness-product")).toBeVisible();
    await captureModalPair(
      page,
      app,
      assembly,
      "assembly-product",
      "ASM_A + ASM_B, default 20 bp overlap",
    );
    await page.keyboard.press("Escape");
    await expect(assembly).toHaveCount(0);

    // ---- In-Fusion uses the same wizard chrome -------------------------
    await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
    await page
      .getByRole("menu", { name: "Actions menu" })
      .getByRole("menuitem", { name: "In-Fusion Cloning", exact: true })
      .click();
    await page
      .getByRole("menu", { name: "In-Fusion Cloning" })
      .getByRole("menuitem", { name: "Insert Fragment…", exact: true })
      .click();
    const infusion = page.getByTestId("assembly-dialog");
    await expect(infusion).toBeVisible();
    await captureModalPair(page, app, infusion, "infusion-vector", "ASM_A + ASM_B");
    await page.keyboard.press("Escape");
    await expect(infusion).toHaveCount(0);

    // ---- gel viewer ----------------------------------------------------
    await chooseMenuItem(page, "Tools", /^Simulate Agarose Gel/);
    const gelDialog = page.getByTestId("gel-create-dialog");
    await expect(gelDialog).toBeVisible();
    await gelDialog.getByTestId("gel-create-choose").click();
    await gelDialog.getByTestId("gel-create-choose-open").click();
    await gelDialog.getByTestId("gel-create-open-document").first().click();
    await expect(gelDialog.getByTestId("gel-create-lane")).toHaveCount(1);
    // The chooser is a multi-select menu and stays open after a pick; close it
    // explicitly so it cannot overlay the submit button.
    const chooser = gelDialog.getByTestId("gel-create-choose");
    if ((await chooser.getAttribute("aria-expanded")) === "true") {
      await chooser.click();
    }
    await expect(chooser).toHaveAttribute("aria-expanded", "false");
    await gelDialog.getByTestId("gel-create-submit").click();
    await expect(page.getByTestId("gel-view")).toBeVisible();
    await capturePair(page, app, "gel-viewer", "open circular/linear/assembly documents");
    await page.getByTestId("gel-close").click();
    await expect(page.getByTestId("gel-view")).toHaveCount(0);

    // ---- preferences ---------------------------------------------------
    await openPreferences(page);
    const preferences = page.getByTestId("preferences-dialog");
    await captureModalPair(page, app, preferences, "preferences", "appearance section");
    await preferences.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(preferences).toHaveCount(0);

    writeEvidenceJson("dark-surface-scan.json", darkSurfaceScans);

    // A written index for the report's matrix table.
    const conditions = JSON.parse(
      readFileSync(path.join(EVIDENCE_DIR, "conditions.json"), "utf8"),
    ) as readonly { surface: string; theme: string; file: string }[];
    expect(conditions.length).toBeGreaterThanOrEqual(36);
    expect(conditions.filter((entry) => entry.theme === "dark").length).toBe(
      conditions.filter((entry) => entry.theme === "light").length,
    );
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("gate 1: every preference survives relaunch and is stored literally", async () => {
  const workspace = createWorkspace();
  let launched = await launch(workspace);
  const startUpObservations: {
    preference: string;
    initialTheme: string | undefined;
    settledTheme: string;
  }[] = [];
  try {
    for (const preference of ["light", "dark", "system"] as const) {
      await setPreference(launched.page, launched.app, preference);
      const stored = readStoredSettings(workspace);
      expect(stored?.settings.display.appearance, `stored ${preference}`).toBe(preference);

      await forceExit(launched.app);
      launched = await launch(workspace);
      const initial = await launched.page.evaluate(() => window.slapgene?.initialTheme);
      // System resolves through the live OS reading; Linux/GTK finishes that
      // reading shortly after launch, so wait for a stable agreement and record
      // what the very first frame carried.
      const expected =
        preference === "system" ? await settleSystemTheme(launched.page, launched.app) : preference;
      startUpObservations.push({
        preference,
        initialTheme: initial,
        settledTheme: expected,
      });
      if (preference !== "system") {
        expect(initial, `preload carries the resolved ${preference} theme`).toBe(expected);
      }
      await expect.poll(async () => (await themeState(launched.page)).attribute).toBe(expected);
      expect((await assertTheme(launched.page, expected)).darkClass).toBe(expected === "dark");
      expect(readStoredSettings(workspace)?.settings.display.appearance).toBe(preference);
    }
    writeEvidenceJson("system-startup.json", startUpObservations);
  } finally {
    await forceExit(launched.app);
    removeWorkspace(workspace);
  }
});

test("gate 2: System follows an OS change while an explicit preference does not", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  const original = await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource);
  try {
    await setPreference(page, app, "system");
    // A new install already defaults to System, so choosing it writes nothing:
    // an absent file still means the stored preference is System.
    const storedSystem = readStoredSettings(workspace);
    expect(
      storedSystem === null || storedSystem.settings.display.appearance === "system",
      "a new install stores System by default",
    ).toBe(true);
    const started = await settleSystemTheme(page, app);

    const other = started === "dark" ? "light" : "dark";
    await emulateOsAppearance(app, other);
    await expect
      .poll(async () => {
        const os = await osResolvedTheme(app);
        const dom = (await themeState(page)).resolvedTheme;
        return os === other && dom === other;
      })
      .toBe(true);
    // An OS change never writes the resolved value back into the file.
    const storedAfterOsChange = readStoredSettings(workspace);
    expect(
      storedAfterOsChange === null || storedAfterOsChange.settings.display.appearance === "system",
      "an OS change must not rewrite the stored preference",
    ).toBe(true);

    await emulateOsAppearance(app, started);
    await expect
      .poll(async () => {
        const os = await osResolvedTheme(app);
        const dom = (await themeState(page)).resolvedTheme;
        return os === started && dom === started;
      })
      .toBe(true);

    // An explicit preference ignores the same OS signal.
    await setPreference(page, app, "light");
    await emulateOsAppearance(app, "dark");
    await page.waitForTimeout(250);
    expect((await assertTheme(page, "light")).darkClass).toBe(false);
    await emulateOsAppearance(app, "light");
    await page.waitForTimeout(250);

    await setPreference(page, app, "dark");
    await emulateOsAppearance(app, "light");
    await page.waitForTimeout(250);
    expect((await assertTheme(page, "dark")).darkClass).toBe(true);
  } finally {
    await emulateOsAppearance(app, original);
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("gate 3: a theme toggle keeps the document, selection, scroll, dialog and History intact", async () => {
  const workspace = createWorkspace();
  const bytesBefore = readFileSync(workspace.circular);
  const { app, page } = await launch(workspace);
  try {
    await setPreference(page, app, "light");
    await openFile(page, app, workspace.circular);
    await recordHistoryThemeEvent(page);
    // The scroll half of this gate needs a surface that actually overflows.
    // The sequence rows fit at 1600x1000 for this 2686 bp plasmid, so this gate
    // runs at the documented 960x640 floor and records that condition.
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.setSize(960, 640);
      window?.center();
    });
    await expect.poll(async () => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(960);
    await openView(page, "Sequence");
    await expect(activeSequence(page).locator(".veRowView")).toBeVisible();

    // A real selection through the search surface.
    await page.keyboard.press("Control+f");
    await expect(page.getByTestId("find-bar")).toBeVisible();
    await page.getByTestId("find-input").fill("rev join");
    await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
    await page.getByTestId("find-close").click();
    await expect(page.getByTestId("find-bar")).toHaveCount(0);
    const selection = (): Promise<string> =>
      page
        .getByTestId("info-selection-spans")
        .textContent()
        .then((text) => text?.trim() ?? "");

    // A feature hit navigates to the Map view; return to Sequence before
    // reading or scrolling the sequence surface.
    await openView(page, "Sequence");
    await expect(activeSequence(page).locator(".veRowView")).toBeVisible();

    // Mark the mounted OVE editor and the rendered residues: a theme change
    // must not remount the editor or re-render different sequence text.
    const editor = activeSequence(page).locator(".veEditor").first();
    const editorProbe = `theme-qa-${String(Date.now())}`;
    await editor.evaluate((element, value) => {
      element.setAttribute("data-theme-qa-probe", value);
    }, editorProbe);
    const renderedResidues = async (): Promise<string> =>
      (await activeSequence(page).locator(".ve-row-item-sequence text").allTextContents())
        .join("")
        .replace(/[^A-Za-z]/gu, "")
        .toUpperCase();
    const residuesBefore = await renderedResidues();
    expect(residuesBefore.length).toBeGreaterThan(0);
    // The row view virtualises which rows are in the DOM, so the rendered text
    // length is recorded as context rather than compared frame by frame; the
    // document's own length, features and bytes are the integrity authority.

    // Scroll the active sequence surface and keep that position.
    const sequenceBox = await activeSequence(page).locator(".veRowView").first().boundingBox();
    if (sequenceBox === null) throw new Error("sequence row view has no box");
    await page.mouse.move(
      sequenceBox.x + sequenceBox.width / 2,
      sequenceBox.y + sequenceBox.height / 2,
    );
    await page.mouse.wheel(0, 260);
    await page.waitForTimeout(150);
    const scrollBefore = await viewScrollState(page);
    expect(scrollBefore, "the sequence surface must be scrolled for this gate").not.toBeNull();
    if (scrollBefore === null) throw new Error("the sequence surface is not scrolled");
    expect(scrollBefore.top, "wheel moved the sequence rows").toBeGreaterThan(0);

    const factsBefore = await documentFacts(page);
    const selectionBefore = await selection();
    expect(selectionBefore).not.toBe("");
    expect(Number(factsBefore.history)).toBeGreaterThanOrEqual(1);
    const viewport = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));

    // The dialog stays open across both flips, with its fields unchanged.
    await chooseMenuItem(page, "Features", "Add Feature…");
    const dialog = page.getByTestId("feature-edit-dialog");
    await expect(dialog).toBeVisible();
    const locationBefore = await dialog.getByTestId("feature-edit-location").textContent();
    const nameBefore = await dialog.getByTestId("feature-edit-name").inputValue();

    for (const theme of ["dark", "light", "dark", "light"] as const) {
      await applyThemeContract(page, theme);
      await expect(dialog, `dialog stays open on ${theme}`).toBeVisible();
      expect(await dialog.getByTestId("feature-edit-location").textContent()).toBe(locationBefore);
      expect(await dialog.getByTestId("feature-edit-name").inputValue()).toBe(nameBefore);
      expect(await documentFacts(page)).toEqual(factsBefore);
      expect(await selection()).toBe(selectionBefore);
      await expect
        .poll(async () => (await viewScrollState(page))?.top ?? -1)
        .toBe(scrollBefore.top);
      await expect(
        activeSequence(page).locator(`.veEditor[data-theme-qa-probe="${editorProbe}"]`),
        `OVE editor element survives the ${theme} flip`,
      ).toHaveCount(1);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // The real preference path: each toggle re-renders the theme only.
    for (const preference of ["dark", "light", "system", "light"] as const) {
      await setPreference(page, app, preference);
      expect(await documentFacts(page)).toEqual(factsBefore);
      expect(await selection()).toBe(selectionBefore);
      await expect
        .poll(async () => (await viewScrollState(page))?.top ?? -1)
        .toBe(scrollBefore.top);
      await expect(
        activeSequence(page).locator(`.veEditor[data-theme-qa-probe="${editorProbe}"]`),
        `OVE editor element survives the ${preference} preference change`,
      ).toHaveCount(1);
    }

    expect(await documentFacts(page)).toEqual(factsBefore);
    const scrollAfter = await viewScrollState(page);
    expect(scrollAfter, "the sequence surface stays scrolled").not.toBeNull();
    if (scrollAfter === null) throw new Error("the sequence surface is not scrolled");
    expect(scrollAfter.top).toBe(scrollBefore.top);
    expect(readFileSync(workspace.circular).equals(bytesBefore)).toBe(true);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    expect(await page.getByTestId("document-tab").getAttribute("aria-selected")).toBe("true");
    writeEvidenceJson("gate3-toggle.json", {
      viewport,
      factsBefore,
      selectionBefore,
      scrollBefore,
      scrollAfter,
      dialog: { location: locationBefore, name: nameBefore },
      ove: {
        editorProbe,
        renderedResidueCharacters: residuesBefore.length,
        editorSurvived: true,
      },
      fileBytesUnchanged: true,
      generatedAt: new Date().toISOString(),
    });
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("gate 4 evidence: every dark capture is listed with its measured surfaces", async () => {
  // The dark-surface scan runs inside the matrix test for each capture. This
  // test writes the compact index the report links, using the conditions the
  // matrix produced, and fails if the matrix did not run.
  const conditions = JSON.parse(
    readFileSync(path.join(EVIDENCE_DIR, "conditions.json"), "utf8"),
  ) as readonly {
    surface: string;
    theme: string;
    file: string;
    bodyBackground: string;
  }[];
  const dark = conditions.filter((entry) => entry.theme === "dark");
  expect(dark.length).toBeGreaterThanOrEqual(18);
  for (const entry of dark) {
    expect(luminance(parseColour(entry.bodyBackground)), entry.file).toBeLessThan(0.2);
  }
  writeEvidenceJson("matrix-index.json", {
    capturePairs: dark.length,
    captures: conditions,
    generatedAt: new Date().toISOString(),
  });
});
