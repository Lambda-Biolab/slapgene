import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ElectronApplication } from "@playwright/test";

import { launchShell, expect, test } from "./fixtures";
import { forceExit } from "./force-exit";

interface NativeMenuItem {
  readonly label: string;
  readonly role: string | null;
  readonly accelerator: string | null;
  readonly submenu: readonly NativeMenuItem[] | null;
}

async function nativeMenuItems(
  electronApp: ElectronApplication,
): Promise<readonly NativeMenuItem[]> {
  return electronApp.evaluate(({ Menu }) => {
    const serialize = (item: Electron.MenuItem): NativeMenuItem => ({
      label: item.label,
      role: item.role ?? null,
      accelerator: item.accelerator ?? null,
      submenu: item.submenu ? item.submenu.items.map(serialize) : null,
    });
    const menu = Menu.getApplicationMenu();
    return menu === null ? [] : menu.items.map(serialize);
  });
}

function flatten(items: readonly NativeMenuItem[]): readonly NativeMenuItem[] {
  return items.flatMap((item) => [item, ...(item.submenu === null ? [] : flatten(item.submenu))]);
}

async function isFullScreen(electronApp: ElectronApplication): Promise<boolean> {
  return electronApp.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    return window?.isFullScreen() ?? false;
  });
}

/**
 * Send the native full-screen accelerator through Electron's input path. A
 * native menu accelerator is handled by the OS/menu layer before Playwright's
 * renderer-focused key dispatch, so the focused webContents receives the key
 * event the same way a physical F11 press would.
 */
async function pressFullScreenAccelerator(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    if (contents === undefined) throw new Error("the main window is not available");
    contents.sendInputEvent({ type: "keyDown", keyCode: "F11" });
    contents.sendInputEvent({ type: "keyUp", keyCode: "F11" });
  });
}

const RENDERER_MENU_LABELS = [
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
] as const;

test("exposes the platform native menu and toggles full screen from its role accelerator", async ({
  electronApp,
  appWindow,
}) => {
  await expect(appWindow.getByRole("heading", { name: "Map view" })).toBeVisible();
  expect(await appWindow.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([
    1280, 800,
  ]);

  const expectedLabels =
    process.platform === "darwin" ? ["SlapGene", ...RENDERER_MENU_LABELS] : ["SlapGene"];
  await expect
    .poll(async () => (await nativeMenuItems(electronApp)).map((item) => item.label))
    .toEqual(expectedLabels);

  const topLevel = await nativeMenuItems(electronApp);
  if (process.platform === "darwin") {
    await expect(appWindow.getByRole("menubar", { name: "Application menu" })).toHaveCount(0);
    for (const heading of RENDERER_MENU_LABELS) {
      expect(topLevel.map((item) => item.label)).toContain(heading);
    }
  } else {
    for (const heading of ["File", "Edit", "View", "Window"]) {
      expect(topLevel.map((item) => item.label)).not.toContain(heading);
    }
    await expect(appWindow.getByRole("menubar", { name: "Application menu" })).toBeVisible();
  }

  const items = flatten(topLevel);
  const fullScreen = items.find((item) => item.role === "togglefullscreen");
  expect(fullScreen).toBeDefined();
  expect(fullScreen?.accelerator).toBe(process.platform === "darwin" ? "Control+Command+F" : "F11");
  expect(items.some((item) => item.role === "quit")).toBe(true);
  if (process.platform !== "darwin") {
    expect(items.some((item) => item.role === "minimize")).toBe(true);
    expect(items.some((item) => item.role === "close")).toBe(true);
  }

  expect(await isFullScreen(electronApp)).toBe(false);

  await pressFullScreenAccelerator(electronApp);
  await expect.poll(() => isFullScreen(electronApp)).toBe(true);

  await pressFullScreenAccelerator(electronApp);
  await expect.poll(() => isFullScreen(electronApp)).toBe(false);
});

test("sizes the macOS workspace across the full window height without an in-window menu bar", async ({
  appWindow,
}) => {
  test.skip(process.platform !== "darwin", "macOS native menu bar only");
  await expect(appWindow.getByRole("heading", { name: "Map view" })).toBeVisible();
  const layout = await appWindow.evaluate(() => {
    const shell = document.querySelector<HTMLElement>(".shell");
    const workspace = document.querySelector<HTMLElement>(".workspace");
    return {
      gridRows: shell === null ? [] : getComputedStyle(shell).gridTemplateRows.split(" "),
      workspaceHeight: workspace?.getBoundingClientRect().height ?? 0,
      viewportHeight: window.innerHeight,
    };
  });
  expect(layout.gridRows).toHaveLength(2);
  expect(layout.workspaceHeight).toBeGreaterThan(layout.viewportHeight - 120);
});

test("routes a macOS menu bar command to the renderer", async ({ electronApp, appWindow }) => {
  test.skip(process.platform !== "darwin", "macOS native menu bar only");
  await expect(appWindow.getByRole("tab", { name: "Map" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect
    .poll(() =>
      electronApp.evaluate(({ Menu }) => {
        const view = Menu.getApplicationMenu()?.items.find((item) => item.label === "View");
        return (
          view?.submenu?.items.some(
            (item) => item.label.startsWith("Sequence") && item.label.endsWith("⌘2"),
          ) ?? false
        );
      }),
    )
    .toBe(true);

  await electronApp.evaluate(({ Menu }) => {
    const view = Menu.getApplicationMenu()?.items.find((item) => item.label === "View");
    const sequence = view?.submenu?.items.find((item) => item.label.startsWith("Sequence"));
    if (sequence === undefined) throw new Error("View > Sequence is missing from the native menu");
    sequence.click();
  });

  await expect(appWindow.getByRole("tab", { name: "Sequence" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("routes the macOS About item to the SlapGene About dialog", async ({
  electronApp,
  appWindow,
}) => {
  test.skip(process.platform !== "darwin", "macOS native menu bar only");
  await expect
    .poll(() =>
      electronApp.evaluate(({ Menu }) => {
        const slapgene = Menu.getApplicationMenu()?.items.find((item) => item.label === "SlapGene");
        return slapgene?.submenu?.items.some((item) => item.label === "About SlapGene") ?? false;
      }),
    )
    .toBe(true);

  await electronApp.evaluate(({ Menu }) => {
    const slapgene = Menu.getApplicationMenu()?.items.find((item) => item.label === "SlapGene");
    const about = slapgene?.submenu?.items.find((item) => item.label === "About SlapGene");
    if (about === undefined) throw new Error("SlapGene > About SlapGene is missing from the menu");
    about.click();
  });

  const dialog = appWindow.getByTestId("about-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("about-credits")).toContainText("Antonio Lamb");
  await expect(dialog.getByTestId("about-lambda-biolab-logo")).toBeVisible();

  await appWindow.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("keeps the openFilesFullScreen startup preference while toggling full screen natively", async () => {
  const userDataDir = mkdtempSync(path.join(tmpdir(), "slapgene-native-menu-"));
  mkdirSync(userDataDir, { recursive: true });
  const settingsPath = path.join(userDataDir, "settings.json");
  const originalSettings = `${JSON.stringify(
    {
      schemaVersion: 1,
      settings: {
        general: { openFilesFullScreen: true },
        display: { showInfoPanel: true },
      },
    },
    null,
    2,
  )}\n`;
  writeFileSync(settingsPath, originalSettings, "utf8");

  const application = await launchShell(userDataDir);
  try {
    const page = await application.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
    await expect.poll(() => isFullScreen(application)).toBe(true);

    await pressFullScreenAccelerator(application);
    await expect.poll(() => isFullScreen(application)).toBe(false);

    // Native full-screen toggling is runtime window state, not a settings edit.
    expect(readFileSync(settingsPath, "utf8")).toBe(originalSettings);
  } finally {
    await forceExit(application);
    rmSync(userDataDir, { recursive: true, force: true });
  }
});
