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
 * Export Feature Data E2E.
 *
 * A real GenBank document (`tests/data/pUC19.gb`, one `source` feature) is
 * opened in the real Electron renderer. The dialog keeps the reviewed default
 * columns (Feature name and Location), the documented main-process seam
 * supplies the save path, and main writes the text through the new export
 * channel. The test reads the written file and proves the tabular row, its
 * SnapGene location notation, and that exporting did not advance the document
 * revision or History.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g02b-feature-export-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly puc19: string;
  readonly exported: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-feature-export-"));
  const puc19 = path.join(root, "pUC19.gb");
  const exported = path.join(root, "Features from pUC19.txt");
  copyFileSync(PUC19_FIXTURE, puc19);
  return { root, userDataDir: path.join(root, "user-data"), puc19, exported };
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

type Seam = {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
};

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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", { name: item });
}

async function infoCount(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

test("exports the default feature columns to a tab-delimited file without touching the document", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    expect(await infoCount(page, "info-document-features")).toBe("1");
    const revisionBefore = await infoCount(page, "info-document-revision");
    const historyBefore = await infoCount(page, "info-document-history");
    expect(revisionBefore).toBe("0");
    // A flat GenBank load has no History v2 graph, so no History is shown.
    expect(historyBefore).toBe("");

    const exportItem = await menuItem(page, "Features", /^Export Feature Data/);
    await expect(exportItem).toHaveAttribute("data-availability", "available");
    await exportItem.click();

    const dialog = page.getByTestId("feature-export-dialog");
    await expect(dialog).toBeVisible();

    // The reviewed default selection, with the optional columns off.
    await expect(dialog.getByTestId("feature-export-column-name")).toBeChecked();
    await expect(dialog.getByTestId("feature-export-column-location")).toBeChecked();
    await expect(dialog.getByTestId("feature-export-column-size")).not.toBeChecked();
    await expect(dialog.getByTestId("feature-export-column-directionality")).not.toBeChecked();
    await expect(dialog.getByTestId("feature-export-column-type")).not.toBeChecked();
    await expect(dialog.getByTestId("feature-export-delimiter")).toHaveValue("tab");
    await expect(dialog.getByTestId("feature-export-format")).toContainText(
      "Tab-delimited values · 1 feature",
    );
    await expect(dialog.getByTestId("feature-export-file-name")).toContainText(
      "Features from SYNPUC19CV.txt",
    );

    // The preview uses the same escaping and location notation as the file.
    const preview = dialog.getByTestId("feature-export-preview").locator("pre");
    expect((await preview.textContent())?.trim()).toBe("Cloning vector pUC19c\t1..2686");

    await setSeamPath(app, "setNextSavePath", workspace.exported);
    await dialog.getByTestId("feature-export-submit").click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => existsSync(workspace.exported)).toBe(true);

    const written = readFileSync(workspace.exported, "utf8");
    expect(written).toBe("Cloning vector pUC19c\t1..2686\n");
    expect(written.endsWith("\n")).toBe(true);
    expect(written.endsWith("\n\n")).toBe(false);

    // A feature export is a read: no revision advance and no History events.
    expect(await infoCount(page, "info-document-features")).toBe("1");
    expect(await infoCount(page, "info-document-revision")).toBe(revisionBefore);
    expect(await infoCount(page, "info-document-history")).toBe(historyBefore);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
