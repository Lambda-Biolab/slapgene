import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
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
 * Focused keyboard shortcut parity E2E.
 *
 * Runs the real Electron renderer, core authority and format codecs against the
 * pUC19 GenBank fixture copied into a temporary workspace. The dialog seam only
 * supplies file paths; every shortcut goes through the renderer's one keydown
 * dispatcher and the public menu command path.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "keyboard-shortcuts-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly puc19: string;
  readonly gelTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "slapgene-keyboard-shortcuts-"));
  const puc19 = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, puc19);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    puc19,
    gelTarget: path.join(root, "gel-project.sdna"),
  };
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

async function launchApp(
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
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
  });
  await page.bringToFront();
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

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", { name: item });
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

async function pressSelectRangeShortcut(page: Page): Promise<void> {
  await page.keyboard.press("Control+Shift+>");
}

test("Go To, Select Range, Invert Selection, Duplicate Feature and Save All work from the keyboard", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    expect(await infoText(page, "info-document-revision")).toBe("0");

    // Go To validates 1-based position 100 and moves the caret to 99, revealing it.
    await page.keyboard.press("Control+g");
    const goTo = page.getByTestId("coordinate-dialog");
    await expect(goTo).toBeVisible();
    await expect(goTo.getByRole("heading", { name: "Go To" })).toBeVisible();
    await goTo.getByTestId("coordinate-dialog-position").fill("100");
    await goTo.getByTestId("coordinate-dialog-submit").click();
    await expect(goTo).toHaveCount(0);
    expect(await infoText(page, "info-selection-caret")).toBe("99");
    expect(await infoText(page, "info-document-revision")).toBe("0");

    // Select Range applies the 1-based inclusive 10..20 selection as core [9,20).
    await pressSelectRangeShortcut(page);
    const rangeDialog = page.getByTestId("coordinate-dialog");
    await expect(rangeDialog.getByRole("heading", { name: "Select Range" })).toBeVisible();
    await rangeDialog.getByTestId("coordinate-dialog-start").fill("10");
    await rangeDialog.getByTestId("coordinate-dialog-end").fill("20");
    await rangeDialog.getByTestId("coordinate-dialog-submit").click();
    await expect(rangeDialog).toHaveCount(0);
    expect(await infoText(page, "info-selection-spans")).toBe("1");
    expect(await infoText(page, "info-selection-length")).toBe("11");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 9–20");

    // Invert Selection is a selection-only update over the complement spans.
    await page.keyboard.press("Control+Shift+i");
    expect(await infoText(page, "info-selection-spans")).toBe("2");
    expect(await infoText(page, "info-selection-length")).toBe("2675");
    expect(await infoText(page, "info-document-revision")).toBe("0");

    // Duplicate Feature is Ctrl+Shift+T and adds one fresh copy; Trace stays in Tools.
    await page.getByRole("tab", { name: "Features", exact: true }).click();
    const rows = page.getByTestId("features-table").getByTestId("features-table-row");
    await expect(rows).toHaveCount(1);
    await rows.first().click();
    await page.keyboard.press("Control+Shift+t");
    await expect(rows).toHaveCount(2);
    await expect(page.getByTestId("trace-dialog")).toHaveCount(0);
    expect(await infoText(page, "info-document-features")).toBe("2");
    expect(await infoText(page, "info-document-revision")).toBe("1");
    await expect(page.getByTestId("status-message")).toContainText("Duplicated feature");
    const trace = await menuItem(page, "Tools", "Open Sanger Trace…");
    await expect(trace).toHaveAttribute("data-availability", "available");
    await page.keyboard.press("Escape");

    // Save All saves the dirty document and keeps its tab open.
    await page.keyboard.press("Control+Alt+s");
    await expect.poll(async () => infoText(page, "info-document-dirty")).toBe("saved");
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("status-message")).toContainText("Saved all documents");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("Close All prompts for a dirty molecule and preserves it on Cancel", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    await page.getByRole("tab", { name: "Features", exact: true }).click();
    const rows = page.getByTestId("features-table").getByTestId("features-table-row");
    await rows.first().click();
    await page.keyboard.press("Control+Shift+t");
    await expect(rows).toHaveCount(2);
    await expect(page.getByTestId("document-tab-dirty").first()).toHaveAttribute(
      "data-dirty",
      "true",
    );

    await page.keyboard.press("Control+Shift+w");
    const closeDialog = page.getByTestId("close-document-dialog");
    await expect(closeDialog).toBeVisible();
    await closeDialog.getByTestId("close-document-dialog-cancel").click();
    await expect(closeDialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    expect(await infoText(page, "info-document-features")).toBe("2");

    await page.keyboard.press("Control+Shift+w");
    await expect(closeDialog).toBeVisible();
    await closeDialog.getByTestId("close-document-dialog-dont-save").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("Close All refuses before discarding a dirty gel tab, while Ctrl+W still closes only the active tab", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    const gelCommand = await menuItem(page, "Tools", "Simulate Agarose Gel…");
    await gelCommand.click();
    const create = page.getByTestId("gel-create-dialog");
    await create.getByTestId("gel-create-choose").click();
    await create.getByTestId("gel-create-choose-open").click();
    await create.getByRole("menuitem", { name: /^SYNPUC19CV \(/u }).click();
    await create.getByTestId("gel-create-submit").click();
    await expect(create).toHaveCount(0);
    await expect(page.getByTestId("gel-tab")).toHaveCount(1);
    await expect(page.getByTestId("gel-tab-dirty")).toHaveAttribute("data-dirty", "true");

    await page.keyboard.press("Control+Shift+w");
    await expect(page.getByTestId("status-message")).toContainText(
      "Close All stopped because a gel document has unsaved changes",
    );
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("gel-tab")).toHaveCount(1);

    // Save All saves the dirty gel without closing any tab.
    await setNextSavePath(app, workspace.gelTarget);
    await page.keyboard.press("Control+Alt+s");
    await expect
      .poll(async () => page.getByTestId("gel-tab-dirty").getAttribute("data-dirty"))
      .toBe("false");
    await expect(page.getByTestId("status-message")).toContainText("Saved all documents");
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("gel-tab")).toHaveCount(1);

    // Cancelling a dirty molecule prompt keeps the clean gel tab open too.
    await page.getByTestId("document-tab").click();
    await page.getByRole("tab", { name: "Features", exact: true }).click();
    const rows = page.getByTestId("features-table").getByTestId("features-table-row");
    await rows.first().click();
    await page.keyboard.press("Control+Shift+t");
    await expect(rows).toHaveCount(2);
    await page.getByTestId("gel-tab").click();
    await page.keyboard.press("Control+Shift+w");
    const closeDialog = page.getByTestId("close-document-dialog");
    await expect(closeDialog).toBeVisible();
    await expect(page.getByTestId("gel-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await closeDialog.getByTestId("close-document-dialog-cancel").click();
    await expect(closeDialog).toHaveCount(0);
    await expect(page.getByTestId("gel-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);

    // Ctrl+W closes only the active gel tab, leaving the molecule tab open.
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("gel-tab")).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
