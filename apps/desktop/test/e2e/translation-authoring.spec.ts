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
 * Translation authoring E2E: add, edit and remove one translation.
 *
 * Everything runs against the real Electron renderer, the core authority and
 * the pinned OVE surface. The only seam is the documented main-process
 * open/save-dialog path provider.
 *
 * pUC19 is 2,686 bp, which is not a multiple of three, so the whole-molecule
 * selection is the natural refusal case. The test then authors a 300 bp CDS
 * feature; its Features-table row selection is exactly 300 bp, a whole number
 * of codons, and is what Add Translation reads. The amino-acid lane is OVE's
 * own `RowItem/Translations` output, so the assertion is on the lane the
 * adapter projects, not on any renderer authored here.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "translation-authoring-e2e";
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
  readonly puc19: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-translation-authoring-"));
  const puc19 = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, puc19);
  return { root, userDataDir: path.join(root, "user-data"), puc19 };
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
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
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

async function showHistory(page: Page): Promise<void> {
  await page.getByRole("tab", { name: "History", exact: true }).click();
  await expect(page.getByTestId("history-table")).toBeVisible();
}

function featureRows(page: Page): Locator {
  return page.getByTestId("features-table").getByTestId("features-table-row");
}

function featureRow(page: Page, name: string): Locator {
  return featureRows(page).filter({ hasText: name });
}

function translationLane(page: Page): Locator {
  return page.locator('.ove-surface--active[data-panel="sequence"] .translationLayer');
}

test("authors a translation from a CDS range, edits its code and removes it with one undo", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.puc19);
    expect(await infoCount(page, "info-document-translations")).toBe("0");
    expect(await infoCount(page, "info-document-revision")).toBe("0");

    // The whole molecule is 2,686 bp, not a multiple of three. Add Translation
    // names that refusal and cannot submit.
    await page.getByRole("tab", { name: "Sequence", exact: true }).click();
    await (await menuItem(page, "Edit", /^Select All/)).click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    await (await menuItem(page, "Features", /^Add Translation/)).click();
    const refusal = page.getByTestId("translation-edit-dialog");
    await expect(refusal).toBeVisible();
    await expect(refusal.getByTestId("translation-edit-source-refusal")).toContainText(
      "translation.source-not-a-codon-multiple",
    );
    await expect(refusal.getByTestId("translation-edit-submit")).toBeDisabled();
    await expect(refusal.getByTestId("translation-edit-start-codon-note")).toContainText(
      "Non-ATG start codons are not offered yet",
    );
    await page.keyboard.press("Escape");
    await expect(refusal).toHaveCount(0);
    expect(await infoCount(page, "info-document-revision")).toBe("0");

    // The source feature starts as the whole molecule; edit it to a 300 bp CDS
    // so its Features-table row selection is a whole number of codons.
    await page.getByRole("tab", { name: "Features", exact: true }).click();
    await featureRow(page, "source").click();
    const editFeatureItem = await menuItem(page, "Features", /^Edit Feature/);
    await editFeatureItem.click();
    const featureDialog = page.getByTestId("feature-edit-dialog");
    await featureDialog.getByTestId("feature-edit-name").fill("lacZ CDS");
    await featureDialog.getByTestId("feature-edit-type").fill("CDS");
    await featureDialog.getByTestId("feature-edit-start").fill("1");
    await featureDialog.getByTestId("feature-edit-end").fill("300");
    await featureDialog.getByTestId("feature-edit-submit").click();
    await expect(featureDialog).toHaveCount(0);
    await featureRow(page, "lacZ CDS").click();
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    expect(await infoCount(page, "info-document-revision")).toBe("1");

    const addItem = await menuItem(page, "Features", /^Add Translation/);
    await expect(addItem).toHaveAttribute("data-availability", "available");
    await addItem.click();
    const dialog = page.getByTestId("translation-edit-dialog");
    await expect(dialog.getByTestId("translation-edit-source")).toContainText("1–300");
    await expect(dialog.getByTestId("translation-edit-strand")).toHaveValue("forward");
    await expect(dialog.getByTestId("translation-edit-frame")).toHaveValue("1");
    await expect(dialog.getByTestId("translation-edit-codon-table")).toHaveValue("1");
    await expect(dialog.getByTestId("translation-edit-preview-length")).toHaveText("100 aa");
    await expect(dialog.getByTestId("translation-edit-residues")).toContainText("SRVSVMT");

    // The residues are recomputed before applying: table 2 and frame 2 shorten
    // the lane by the one skipped base and change the standard-code residues.
    const standardResidues = await dialog.getByTestId("translation-edit-residues").textContent();
    await dialog.getByTestId("translation-edit-codon-table").selectOption("2");
    await expect
      .poll(async () => dialog.getByTestId("translation-edit-residues").textContent())
      .not.toBe(standardResidues);
    await dialog.getByTestId("translation-edit-frame").selectOption("2");
    await expect(dialog.getByTestId("translation-edit-frame-readout")).toContainText("+2");
    await expect(dialog.getByTestId("translation-edit-preview-length")).toHaveText("99 aa");
    await dialog.getByTestId("translation-edit-notes").fill("authored in E2E");
    await dialog.getByTestId("translation-edit-submit").click();
    await expect(dialog).toHaveCount(0);

    // One add-translation command: one revision, one lane and one History node.
    expect(await infoCount(page, "info-document-translations")).toBe("1");
    expect(await infoCount(page, "info-document-revision")).toBe("2");
    await showHistory(page);
    await expect(page.getByTestId("history-event-count")).toContainText("3 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(3);
    const addTranslation = page
      .getByTestId("history-label")
      .filter({ hasText: /^Add translation /u });
    await expect(addTranslation).toHaveCount(1);
    const addTranslationLabel = (await addTranslation.textContent())?.trim() ?? "";
    expect(addTranslationLabel).toMatch(/^Add translation .+-translation-\d+$/u);
    const translationId = addTranslationLabel.slice("Add translation ".length);
    await page.getByRole("tab", { name: "Sequence", exact: true }).click();
    await expect
      .poll(async () =>
        translationLane(page)
          .locator("title")
          .filter({ hasText: "User Created Translation from BPs 2 to 298" })
          .count(),
      )
      .toBeGreaterThan(0);

    // The add is one undo; redo restores the lane.
    await page.keyboard.press("Control+z");
    await expect.poll(() => infoCount(page, "info-document-translations")).toBe("0");
    expect(await infoCount(page, "info-document-revision")).toBe("3");
    await showHistory(page);
    await expect(page.getByTestId("history-event-count")).toContainText("4 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(4);
    await expect(page.getByTestId("history-label").filter({ hasText: /^Undo$/u })).toHaveCount(1);
    await page.getByRole("tab", { name: "Sequence", exact: true }).click();
    await page.keyboard.press("Control+Shift+z");
    await expect.poll(() => infoCount(page, "info-document-translations")).toBe("1");
    expect(await infoCount(page, "info-document-revision")).toBe("4");
    await showHistory(page);
    await expect(page.getByTestId("history-event-count")).toContainText("5 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(5);
    await expect(page.getByTestId("history-label").filter({ hasText: "Redo" })).toHaveCount(1);

    // Edit the genetic code; the dialog preselects the recorded table and frame.
    const editItem = await menuItem(page, "Features", /^Edit Translation/);
    await expect(editItem).toHaveAttribute("data-availability", "available");
    await editItem.click();
    const editDialog = page.getByTestId("translation-edit-dialog");
    await expect(editDialog.getByTestId("translation-edit-source")).toContainText("1–300");
    await expect(editDialog.getByTestId("translation-edit-frame")).toHaveValue("2");
    await expect(editDialog.getByTestId("translation-edit-codon-table")).toHaveValue("2");
    await expect(editDialog.getByTestId("translation-edit-notes")).toHaveValue("authored in E2E");
    await editDialog.getByTestId("translation-edit-codon-table").selectOption("11");
    await editDialog.getByTestId("translation-edit-notes").fill("edited in E2E");
    await editDialog.getByTestId("translation-edit-submit").click();
    await expect(editDialog).toHaveCount(0);
    expect(await infoCount(page, "info-document-translations")).toBe("1");
    expect(await infoCount(page, "info-document-revision")).toBe("5");
    await expect(page.getByTestId("history-event-count")).toContainText("6 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(6);
    await expect(
      page.getByTestId("history-label").filter({ hasText: `Update translation ${translationId}` }),
    ).toHaveCount(1);

    // Remove through the dialog's own button; one remove-translation.
    const removeItem = await menuItem(page, "Features", /^Remove Translation/);
    await expect(removeItem).toHaveAttribute("data-availability", "available");
    await removeItem.click();
    const removeDialog = page.getByTestId("translation-edit-dialog");
    await expect(removeDialog.getByTestId("translation-edit-remove")).toBeVisible();
    await removeDialog.getByTestId("translation-edit-remove").click();
    await expect(removeDialog).toHaveCount(0);
    expect(await infoCount(page, "info-document-translations")).toBe("0");
    expect(await infoCount(page, "info-document-revision")).toBe("6");
    await expect(page.getByTestId("history-event-count")).toContainText("7 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(7);
    await expect(
      page.getByTestId("history-label").filter({ hasText: `Remove translation ${translationId}` }),
    ).toHaveCount(1);

    // One undo restores the whole record.
    await page.keyboard.press("Control+z");
    await expect.poll(() => infoCount(page, "info-document-translations")).toBe("1");
    expect(await infoCount(page, "info-document-revision")).toBe("7");
    await expect(page.getByTestId("history-event-count")).toContainText("8 recorded events");
    await expect(page.getByTestId("history-event")).toHaveCount(8);
    await expect(page.getByTestId("history-label").filter({ hasText: /^Undo$/u })).toHaveCount(2);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
