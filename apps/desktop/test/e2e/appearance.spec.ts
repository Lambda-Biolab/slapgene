import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
 * Appearance (light / dark / system) end to end.
 *
 * Everything here drives the production Electron renderer, the real main-process
 * settings file and the real `nativeTheme` resolution. The only seam is the
 * documented dialog path provider used to open a document.
 *
 * The OS reading is emulated through `nativeTheme.themeSource` from the main
 * process, which is the only way to change "the operating system" in a test
 * while the application is running.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "dark-mode-runtime-e2e";
const GENBANK_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.gb",
);

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly documentTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-appearance-"));
  const userDataDir = path.join(root, "user-data");
  mkdirSync(userDataDir, { recursive: true });
  const documentTarget = path.join(root, "appearance_vector.gb");
  writeFileSync(
    documentTarget,
    readFileSync(GENBANK_FIXTURE, "utf8").replaceAll("annotated_preservation", "appearance_vector"),
    "utf8",
  );
  return { root, userDataDir, documentTarget };
}

function removeWorkspace(workspace: Workspace): void {
  rmSync(workspace.root, { recursive: true, force: true });
}

function settingsPath(workspace: Workspace): string {
  return path.join(workspace.userDataDir, "settings.json");
}

interface StoredDisplay {
  readonly showInfoPanel: boolean;
  readonly showFeatureLabels: boolean;
  readonly showCutsiteLabels: boolean;
  readonly showReverseStrand: boolean;
  readonly appearance?: string;
}

interface StoredSettings {
  readonly schemaVersion: number;
  readonly settings: {
    readonly general: { readonly openFilesFullScreen: boolean };
    readonly display: StoredDisplay;
    readonly enzymeSets?: { readonly userSets: readonly unknown[] };
  };
}

function readStoredSettings(workspace: Workspace): StoredSettings {
  return JSON.parse(readFileSync(settingsPath(workspace), "utf8")) as StoredSettings;
}

/** A settings file exactly as the build before dark mode wrote it. */
function writeLegacySettings(workspace: Workspace): void {
  writeFileSync(
    settingsPath(workspace),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        settings: {
          general: { openFilesFullScreen: false },
          display: {
            showInfoPanel: true,
            showFeatureLabels: true,
            showCutsiteLabels: true,
            showReverseStrand: true,
          },
          enzymeSets: { userSets: [{ name: "Mine", enzymes: ["EcoRI"] }] },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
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

async function openPreferences(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await page.getByRole("menuitem", { name: "Preferences…" }).click();
  const dialog = page.getByTestId("preferences-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("preference-section-display").click();
}

/** The frozen DOM contract: `data-theme` and `bp3-dark` on `<html>`. */
async function themeState(
  page: Page,
): Promise<{ readonly attribute: string | null; readonly darkClass: boolean }> {
  return page.evaluate(() => ({
    attribute: document.documentElement.getAttribute("data-theme"),
    darkClass: document.documentElement.classList.contains("bp3-dark"),
  }));
}

interface SurfaceColours {
  readonly shell: string;
  readonly menubar: string;
}

/** Two representative shell surfaces, as the renderer actually paints them. */
async function surfaceColours(page: Page): Promise<SurfaceColours> {
  return page.evaluate(() => {
    const element = document.querySelector(".menubar");
    return {
      shell: getComputedStyle(document.body).backgroundColor,
      menubar: element === null ? "" : getComputedStyle(element).backgroundColor,
    };
  });
}

/** Emulate the operating system appearance while the application runs. */
async function emulateOsAppearance(
  app: ElectronApplication,
  appearance: "light" | "dark" | "system",
): Promise<void> {
  await app.evaluate(({ nativeTheme }, source) => {
    nativeTheme.themeSource = source;
  }, appearance);
}

/** Open View ▸ Appearance; nothing about a document gates it. */
async function openAppearanceMenu(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "View", exact: true }).click();
  await page.getByRole("menuitem", { name: "Appearance", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /^System/ })).toBeVisible();
}

async function chooseAppearance(
  page: Page,
  preference: "light" | "dark" | "system",
): Promise<void> {
  const dialog = page.getByTestId("preferences-dialog");
  await dialog.getByTestId(`preference-appearance-${preference}`).check();
}

/** The theme on the root element at the moment the window is first visible. */
async function themeWhenVisible(
  app: ElectronApplication,
  page: Page,
): Promise<{ readonly attribute: string | null; readonly darkClass: boolean }> {
  await expect
    .poll(async () =>
      app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? false),
    )
    .toBe(true);
  return themeState(page);
}

/** The window surface behind the renderer, as Electron reports it. */
async function windowBackground(app: ElectronApplication): Promise<string | undefined> {
  return app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]?.getBackgroundColor()?.toLowerCase(),
  );
}

async function expectTheme(page: Page, expected: "light" | "dark"): Promise<void> {
  await expect.poll(async () => (await themeState(page)).attribute).toBe(expected);
  expect((await themeState(page)).darkClass).toBe(expected === "dark");
}

function settingsFileResponse(page: Page) {
  return page.evaluate(async () => {
    const bridge = (
      window as unknown as {
        slapgene?: { readSettings(): Promise<unknown> };
      }
    ).slapgene;
    return bridge === undefined ? null : await bridge.readSettings();
  });
}

test("switches the root theme contract, flips two shell surfaces and persists the choice", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    // Startup follows the OS: main resolves `system` through nativeTheme and
    // the preload carries the resolved value before React mounts. The native
    // reading can settle a moment after launch on Linux, so the first push
    // corrects it and this assertion polls for the settled value.
    const shouldUseDark = await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
    await expectTheme(page, shouldUseDark ? "dark" : "light");

    await openPreferences(page);
    const dialog = page.getByTestId("preferences-dialog");
    await expect(dialog.getByTestId("preference-appearance-light")).toBeVisible();
    await expect(dialog.getByTestId("preference-appearance-dark")).toBeVisible();
    await expect(dialog.getByTestId("preference-appearance-system")).toBeVisible();
    // A new install stores `system`, so System is the checked option.
    await expect(dialog.getByTestId("preference-appearance-system")).toBeChecked();
    // The old unavailable Dark Mode row is gone, not merely disabled.
    await expect(
      dialog.getByTestId("preference-unavailable").filter({ hasText: "Dark Mode" }),
    ).toHaveCount(0);

    await chooseAppearance(page, "dark");
    await expectTheme(page, "dark");
    // The native window surface behind the renderer follows the resolved theme.
    expect(await windowBackground(app)).toBe("#17181a");

    const storedDark = readStoredSettings(workspace);
    expect(storedDark.schemaVersion).toBe(1);
    expect(storedDark.settings.display.appearance).toBe("dark");
    expect(Object.keys(storedDark.settings.display)).toEqual([
      "showInfoPanel",
      "showFeatureLabels",
      "showCutsiteLabels",
      "showReverseStrand",
      "appearance",
    ]);
    // The rest of the group is untouched by choosing an appearance.
    expect(storedDark.settings.display.showInfoPanel).toBe(true);
    expect(storedDark.settings.display.showFeatureLabels).toBe(true);

    await chooseAppearance(page, "light");
    await expectTheme(page, "light");
    expect(readStoredSettings(workspace).settings.display.appearance).toBe("light");
    expect(await windowBackground(app)).toBe("#f4f4f4");

    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    // Closing the dialog leaves the applied theme in place.
    await expectTheme(page, "light");
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("switches appearance from View ▸ Appearance and persists it like the dialog", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    // No document, no selection, no busy state: the submenu works in the empty
    // shell, and a new install stores `system`, so System is the checked row.
    await openAppearanceMenu(page);
    await expect(page.getByRole("menuitem", { name: "System · current" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Light", exact: true })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Dark", exact: true })).toBeVisible();
    await page.getByRole("menuitem", { name: "Light", exact: true }).click();

    // One interaction writes the stored preference and applies it.
    await expectTheme(page, "light");
    expect(readStoredSettings(workspace).settings.display.appearance).toBe("light");
    // The rest of the display group rides along untouched.
    expect(readStoredSettings(workspace).settings.display.showInfoPanel).toBe(true);

    // The checked row moved with the stored value.
    await openAppearanceMenu(page);
    await expect(page.getByRole("menuitem", { name: "Light · current" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "System", exact: true })).toBeVisible();
    await page.getByRole("menuitem", { name: "Dark", exact: true }).click();

    await expectTheme(page, "dark");
    expect(await windowBackground(app)).toBe("#17181a");
    expect(readStoredSettings(workspace).settings.display.appearance).toBe("dark");

    // Both paths agree on the stored value: the dialog's radio shows the choice
    // the menu just wrote.
    await openPreferences(page);
    await expect(
      page.getByTestId("preferences-dialog").getByTestId("preference-appearance-dark"),
    ).toBeChecked();
    await page
      .getByTestId("preferences-dialog")
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
    await expectTheme(page, "dark");
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("choosing the checked entry writes nothing and follows the stored value on a dark OS", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    // A dark operating system with `system` stored: the pixels are dark, the
    // stored value is System, and the menu must mark the stored value.
    await emulateOsAppearance(app, "dark");
    await expectTheme(page, "dark");
    await openAppearanceMenu(page);
    await expect(page.getByRole("menuitem", { name: "System · current" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "Dark", exact: true })).toBeVisible();

    // Choosing the row already in force is a no-op: a fresh install has no
    // settings file, and this must not create one.
    await page.getByRole("menuitem", { name: "System · current" }).click();
    await page.waitForTimeout(500);
    expect(readStoredSettingsOrNull(workspace)).toBeNull();
    await expectTheme(page, "dark");

    // The dialog reads the same stored preference for its own control.
    await openPreferences(page);
    await expect(
      page.getByTestId("preferences-dialog").getByTestId("preference-appearance-system"),
    ).toBeChecked();
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("flips two representative shell surfaces between the two palettes", async () => {
  // This assertion is about the token layer: the shell surfaces read
  // `var(--og-color-*)`, so the dark block under `html[data-theme="dark"]` is
  // what changes them. Track A owns that block; the assertion is strict on
  // purpose, so a missing or partial dark palette fails here instead of being
  // silently accepted.
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openPreferences(page);

    await chooseAppearance(page, "dark");
    await expectTheme(page, "dark");
    const darkColours = await surfaceColours(page);
    expect(darkColours.menubar).not.toBe("");
    expect(darkColours.shell).not.toBe(darkColours.menubar);

    await chooseAppearance(page, "light");
    await expectTheme(page, "light");
    const lightColours = await surfaceColours(page);
    expect(lightColours.shell).not.toBe(darkColours.shell);
    expect(lightColours.menubar).not.toBe(darkColours.menubar);
    expect(lightColours.shell).not.toBe(lightColours.menubar);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("starts a System preference on the settled operating-system theme", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    const shouldUseDark = await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
    const expected = shouldUseDark ? "dark" : "light";

    // The theme handed to the renderer at startup is the settled reading, not
    // Chromium's pre-settle default: an acknowledgement gate would otherwise
    // have to correct the very first frame.
    expect(await page.evaluate(() => window.slapgene?.initialTheme)).toBe(expected);
    await expectTheme(page, expected);
    expect(await windowBackground(app)).toBe(expected === "dark" ? "#17181a" : "#f4f4f4");

    // The frame the user actually sees carries it.
    expect(await themeWhenVisible(app, page)).toEqual({
      attribute: expected,
      darkClass: expected === "dark",
    });
    // A new install still stores the preference, never the resolved value.
    expect(readStoredSettingsOrNull(workspace)).toBeNull();
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("starts an explicit light or dark preference exactly on the first frame", async () => {
  const workspace = createWorkspace();
  let first = await launch(workspace);
  try {
    await openPreferences(first.page);
    await chooseAppearance(first.page, "light");
    await expectTheme(first.page, "light");
  } finally {
    await forceExit(first.app);
  }

  first = await launch(workspace);
  try {
    expect(await first.page.evaluate(() => window.slapgene?.initialTheme)).toBe("light");
    await expectTheme(first.page, "light");
    expect(await windowBackground(first.app)).toBe("#f4f4f4");
    expect((await themeWhenVisible(first.app, first.page)).attribute).toBe("light");

    await openPreferences(first.page);
    await chooseAppearance(first.page, "dark");
    await expectTheme(first.page, "dark");
  } finally {
    await forceExit(first.app);
  }

  first = await launch(workspace);
  try {
    expect(await first.page.evaluate(() => window.slapgene?.initialTheme)).toBe("dark");
    await expectTheme(first.page, "dark");
    expect(await windowBackground(first.app)).toBe("#17181a");
    expect((await themeWhenVisible(first.app, first.page)).attribute).toBe("dark");
  } finally {
    await forceExit(first.app);
    removeWorkspace(workspace);
  }
});

test("follows an emulated operating-system change while the preference is System", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    expect(readStoredSettingsOrNull(workspace)).toBeNull();
    const shouldUseDark = await app.evaluate(({ nativeTheme }) => nativeTheme.shouldUseDarkColors);
    const startTheme = shouldUseDark ? "dark" : "light";
    const otherTheme = startTheme === "dark" ? "light" : "dark";
    await expectTheme(page, startTheme);

    await emulateOsAppearance(app, otherTheme);
    await expectTheme(page, otherTheme);
    expect(await windowBackground(app)).toBe(otherTheme === "dark" ? "#17181a" : "#f4f4f4");

    await emulateOsAppearance(app, startTheme);
    await expectTheme(page, startTheme);
    expect(await windowBackground(app)).toBe(startTheme === "dark" ? "#17181a" : "#f4f4f4");

    // The stored preference is still `system`, and the control says so.
    await openPreferences(page);
    const dialog = page.getByTestId("preferences-dialog");
    await chooseAppearance(page, "system");
    await expect(dialog.getByTestId("preference-appearance-system")).toBeChecked();
    expect(readStoredSettingsOrNull(workspace)).toBeNull();

    await emulateOsAppearance(app, otherTheme);
    await expectTheme(page, otherTheme);
    await emulateOsAppearance(app, "system");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("keeps an explicit preference when the operating system changes", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openPreferences(page);
    await chooseAppearance(page, "light");
    await expectTheme(page, "light");

    await emulateOsAppearance(app, "dark");
    await expectTheme(page, "light");

    await chooseAppearance(page, "dark");
    await expectTheme(page, "dark");
    await emulateOsAppearance(app, "light");
    await expectTheme(page, "dark");

    await page
      .getByTestId("preferences-dialog")
      .getByRole("button", { name: "Cancel", exact: true })
      .click();
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("restores the saved appearance on relaunch before the first paint", async () => {
  const workspace = createWorkspace();
  let first = await launch(workspace);
  try {
    await openPreferences(first.page);
    await chooseAppearance(first.page, "dark");
    await expectTheme(first.page, "dark");
  } finally {
    await forceExit(first.app);
  }

  first = await launch(workspace);
  try {
    // The preload already carried the resolved theme, and the window surface
    // behind the renderer was created with the dark background.
    expect(await first.page.evaluate(() => window.slapgene?.initialTheme)).toBe("dark");
    await expectTheme(first.page, "dark");
    await expect
      .poll(async () =>
        first.app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]?.getBackgroundColor()?.toLowerCase(),
        ),
      )
      .toBe("#17181a");

    // Still dark with no dialog interaction, and the radio agrees.
    await openPreferences(first.page);
    await expect(
      first.page.getByTestId("preferences-dialog").getByTestId("preference-appearance-dark"),
    ).toBeChecked();
  } finally {
    await forceExit(first.app);
    removeWorkspace(workspace);
  }
});

test("loads a legacy settings file without appearance as light and leaves it unmigrated", async () => {
  const workspace = createWorkspace();
  writeLegacySettings(workspace);
  const before = readFileSync(settingsPath(workspace), "utf8");
  const { app, page } = await launch(workspace);
  try {
    // Today's appearance is preserved, not replaced by the new-install default
    // of System (which would follow this light OS for the wrong reason).
    await expectTheme(page, "light");
    expect(await settingsFileResponse(page)).toMatchObject({
      ok: true,
      settings: { display: { appearance: "light" } },
    });
    // A read never rewrites the file.
    expect(readFileSync(settingsPath(workspace), "utf8")).toBe(before);
    expect(before).not.toContain("appearance");

    await openPreferences(page);
    const dialog = page.getByTestId("preferences-dialog");
    await expect(dialog.getByTestId("preference-appearance-light")).toBeChecked();
    await expect(dialog.getByTestId("preference-show-info-panel")).toBeChecked();

    // Saving another row migrates the file by writing the real preference.
    await dialog.getByTestId("preference-show-info-panel").uncheck();
    await dialog.getByTestId("preferences-save").click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => readStoredSettings(workspace).settings.display.appearance)
      .toBe("light");
    expect(readStoredSettings(workspace).settings.enzymeSets).toEqual({
      userSets: [{ name: "Mine", enzymes: ["EcoRI"] }],
    });
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("refuses an invalid appearance value without overwriting the file", async () => {
  const workspace = createWorkspace();
  const corrupt = `${JSON.stringify(
    {
      schemaVersion: 1,
      settings: {
        general: { openFilesFullScreen: false },
        display: {
          showInfoPanel: true,
          showFeatureLabels: true,
          showCutsiteLabels: true,
          showReverseStrand: true,
          appearance: "sepia",
        },
        enzymeSets: { userSets: [] },
      },
    },
    null,
    2,
  )}\n`;
  writeFileSync(settingsPath(workspace), corrupt, "utf8");

  const { app, page } = await launch(workspace);
  try {
    const read = await settingsFileResponse(page);
    expect(read).toMatchObject({ ok: false, code: "invalid-settings" });
    const diagnostics = (read as { diagnostics?: readonly { path?: string }[] }).diagnostics;
    expect(diagnostics?.[0]?.path).toBe("$.display.appearance");

    // The file is byte-identical and the surface reports the refusal.
    expect(readFileSync(settingsPath(workspace), "utf8")).toBe(corrupt);
    await openPreferences(page);
    const dialog = page.getByTestId("preferences-dialog");
    await expect(dialog.getByTestId("preferences-settings-error")).toContainText(
      "invalid-settings",
    );
    await expect(dialog.getByTestId("preferences-save")).toBeDisabled();

    // The update path is strict too: with the unreadable file out of the way,
    // the same bad value is a payload refusal naming the appearance path, and
    // nothing is written.
    rmSync(settingsPath(workspace), { force: true });
    const refused = await page.evaluate(async () => {
      const bridge = (
        window as unknown as {
          slapgene?: { updateSettings(payload: unknown): Promise<unknown> };
        }
      ).slapgene;
      if (bridge === undefined) return null;
      return bridge.updateSettings({
        general: { openFilesFullScreen: false },
        display: {
          showInfoPanel: true,
          showFeatureLabels: true,
          showCutsiteLabels: true,
          showReverseStrand: true,
          appearance: "sepia",
        },
        enzymeSets: { userSets: [] },
        hybridization: {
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
        },
      });
    });
    expect(refused).toMatchObject({ ok: false, code: "invalid-payload" });
    const refusedDiagnostics = (refused as { diagnostics?: readonly { path?: string }[] })
      .diagnostics;
    expect(refusedDiagnostics?.[0]?.path).toBe("$.display.appearance");
    expect(existsSync(settingsPath(workspace))).toBe(false);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("switches appearance without touching a document, its History or the file", async () => {
  const workspace = createWorkspace();
  const fileBytesBefore = readFileSync(workspace.documentTarget);
  const { app, page } = await launch(workspace);
  try {
    await app.evaluate((_electron, openPath) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
        }
      ).__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam.setNextOpenPath(openPath);
    }, workspace.documentTarget);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("info-document-revision")).toBeVisible();

    const info = async (testId: string): Promise<string> =>
      (await page.getByTestId(testId).textContent())?.trim() ?? "";
    const before = {
      revision: await info("info-document-revision"),
      length: await info("info-document-length"),
      history: await info("info-document-history"),
      tab: await page.getByTestId("document-tab").getAttribute("aria-selected"),
    };

    for (const preference of ["dark", "light", "system"] as const) {
      await openPreferences(page);
      await chooseAppearance(page, preference);
      await expect(page.getByTestId("preferences-dialog")).toBeVisible();
      await page
        .getByTestId("preferences-dialog")
        .getByRole("button", { name: "Cancel", exact: true })
        .click();
      await expect(page.getByTestId("preferences-dialog")).toHaveCount(0);
    }

    expect({
      revision: await info("info-document-revision"),
      length: await info("info-document-length"),
      history: await info("info-document-history"),
      tab: await page.getByTestId("document-tab").getAttribute("aria-selected"),
    }).toEqual(before);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    expect(readFileSync(workspace.documentTarget).equals(fileBytesBefore)).toBe(true);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

test("applies the view toggles an appearance save carries with it", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await app.evaluate((_electron, openPath) => {
      const seam = (
        globalThis as typeof globalThis & {
          __slapgeneTestSeam?: { setNextOpenPath(path: string | null): void };
        }
      ).__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam.setNextOpenPath(openPath);
    }, workspace.documentTarget);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);

    const mapLabels = page.locator(
      '.ove-surface--active[data-panel="map"] text.veCircularViewLabelText',
    );
    await expect.poll(async () => mapLabels.count()).toBeGreaterThan(0);

    await openPreferences(page);
    const dialog = page.getByTestId("preferences-dialog");
    await dialog.getByTestId("preference-show-feature-labels").uncheck();
    // Choosing an appearance saves the whole draft, so the view toggle it
    // carries must reach the live surface, not only the settings file.
    await chooseAppearance(page, "dark");
    await expectTheme(page, "dark");

    expect(readStoredSettings(workspace).settings.display.showFeatureLabels).toBe(false);
    await expect
      .poll(async () => (await mapLabels.allTextContents()).map((text) => text.trim()).sort())
      .toEqual(["KpnI", "NdeI"]);
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

function readStoredSettingsOrNull(workspace: Workspace): StoredSettings | null {
  try {
    return readStoredSettings(workspace);
  } catch {
    return null;
  }
}
