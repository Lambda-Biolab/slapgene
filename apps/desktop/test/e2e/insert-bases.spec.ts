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
 * Edit ▸ Paste opens SnapGene's Insert Bases dialog. The clipboard carries the
 * copied residues; the features, primers and colors captured by an in-app copy
 * travel beside it and are transferred when the dialog's checkbox is on.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "insert-bases-e2e";
const SOURCE_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const RECIPIENT_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/history_annotated.dna",
);

interface Workspace {
  readonly root: string;
  readonly source: string;
  readonly recipient: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-insert-bases-"));
  const source = path.join(root, "annotated-source.dna");
  const recipient = path.join(root, "recipient.dna");
  copyFileSync(SOURCE_FIXTURE, source);
  copyFileSync(RECIPIENT_FIXTURE, recipient);
  return { root, source, recipient };
}

function launchEnvironment(workspace: Workspace): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = path.join(workspace.root, "user-data");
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

async function openFile(
  page: Page,
  app: ElectronApplication,
  target: string,
  tabs: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(tabs);
}

async function info(page: Page, testId: string): Promise<string> {
  const locator = page.getByTestId(testId);
  if ((await locator.count()) === 0) return "absent";
  return (await locator.first().textContent())?.trim() ?? "";
}

async function writeClipboard(app: ElectronApplication, text: string): Promise<void> {
  await app.evaluate(({ clipboard }, value) => {
    clipboard.writeText(value);
  }, text);
}

function pane(page: Page): Locator {
  return page.locator('[data-testid="workspace-pane"][data-pane-id="primary"]');
}

async function showSequence(target: Locator): Promise<void> {
  await target.getByRole("tab", { name: "Sequence", exact: true }).click();
  await expect(target.locator('.ove-surface--active[data-panel="sequence"]')).toBeVisible();
}

async function clickResidue(target: Locator, x: number): Promise<void> {
  const line = target
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first();
  const box = await line.boundingBox();
  if (box === null) throw new Error("sequence line has no box");
  await target.page().mouse.click(box.x + Math.min(x, box.width - 4), box.y + box.height / 2);
}

async function chooseEditCommand(page: Page, label: "Copy" | "Paste"): Promise<void> {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Edit menu" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: label, exact: true }).click();
}

async function selectAll(page: Page, target: Locator): Promise<void> {
  await target.getByRole("tab", { name: "Sequence", exact: true }).click();
  await page.keyboard.press("Control+a");
  await expect.poll(async () => info(page, "info-selection-length")).not.toBe("absent");
}

async function featureNames(page: Page): Promise<string[]> {
  await page.getByRole("tab", { name: "Features", exact: true }).click();
  return page.getByTestId("feature-name").allTextContents();
}

test("paste warns about annotations and transfers them into the recipient", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.source, 1);
    const primary = pane(page);
    await showSequence(primary);
    await selectAll(page, primary);
    const sourceLength = Number(
      await info(page, "info-document-length").then((text) => text.replace(" bp", "")),
    );
    const sourceNames = await featureNames(page);
    expect(sourceNames.length).toBeGreaterThan(0);
    await chooseEditCommand(page, "Copy");
    await expect(page.getByTestId("status-message")).toContainText("Copied");
    await openFile(page, app, workspace.recipient, 2);
    await page.getByTestId("document-tab").nth(1).click();
    await showSequence(primary);
    await selectAll(page, primary);

    await chooseEditCommand(page, "Paste");
    const dialog = page.getByTestId("insert-bases-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("insert-bases-location")).toContainText("Replace bases");
    await expect(dialog.getByTestId("insert-bases-transfer")).toBeChecked();
    await expect(dialog.getByTestId("insert-bases-warning")).toContainText(
      "Pasting annotations (even partial ones) will also paste them into the recipient.",
    );
    await expect(dialog.getByTestId("insert-bases-annotations")).toContainText(
      `${String(sourceNames.length)} feature(s)`,
    );
    await dialog.getByTestId("insert-bases-insert").click();
    await expect(dialog).toHaveCount(0);

    // The recipient now holds the copied bases and their annotations.
    await expect
      .poll(async () => info(page, "info-document-length"))
      .toBe(`${String(sourceLength)} bp`);
    await expect
      .poll(async () => info(page, "info-document-features"))
      .toBe(String(sourceNames.length));
    expect(await featureNames(page)).toEqual(sourceNames);
    await expect(page.getByTestId("status-message")).toContainText(
      "with " + String(sourceNames.length) + " feature(s)",
    );

    await page.keyboard.press("Control+z");
    await expect
      .poll(async () => info(page, "info-document-length"))
      .not.toBe(`${String(sourceLength)} bp`);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

async function selectFeature(page: Page, name: string): Promise<void> {
  await page.getByRole("tab", { name: "Features", exact: true }).click();
  const row = page
    .getByTestId("features-table")
    .getByTestId("features-table-row")
    .filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await row.click();
}

test("an annotated paste splits the recipient annotation around the inserted block", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-insert-bases-split-"));
  const source = path.join(root, "source.dna");
  const recipient = path.join(root, "recipient.dna");
  copyFileSync(SOURCE_FIXTURE, source);
  copyFileSync(SOURCE_FIXTURE, recipient);
  const workspace: Workspace = { root, source, recipient };
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.source, 1);
    const primary = pane(page);
    // Copy a range that carries three annotations: the whole `repeat qual`
    // feature plus the parts of the two wrap features it covers.
    await selectFeature(page, "repeat qual");
    await chooseEditCommand(page, "Copy");
    await expect(page.getByTestId("status-message")).toContainText("Copied");

    await openFile(page, app, workspace.recipient, 2);
    await page.getByTestId("document-tab").nth(1).click();
    await showSequence(primary);
    await clickResidue(primary, 30);
    const caret = Number(await info(page, "info-selection-caret"));
    expect(caret).toBeGreaterThan(0);
    expect(caret).toBeLessThan(30);

    await chooseEditCommand(page, "Paste");
    const dialog = page.getByTestId("insert-bases-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("insert-bases-location")).toContainText(
      `Insert after base ${String(caret)}`,
    );
    await expect(dialog.getByTestId("insert-bases-transfer")).toBeChecked();
    await dialog.getByTestId("insert-bases-insert").click();
    await expect(dialog).toHaveCount(0);

    // The recipient `repeat qual` is one annotation split around the block, and
    // the pasted copy occupies the block; nothing extends across it.
    await page.getByRole("tab", { name: "Features", exact: true }).click();
    const rows = page
      .getByTestId("features-table")
      .getByTestId("features-table-row")
      .filter({ hasText: "repeat qual" });
    await expect(rows).toHaveCount(2);
    const locations = await rows.getByTestId("feature-location").allTextContents();
    expect(locations).toContain(`join(0–${String(caret)}, ${String(caret + 30)}–60)`);
    expect(locations).toContain(`${String(caret)}–${String(caret + 30)}`);

    // The split and the transferred annotation are one compound edit, so one
    // undo returns the recipient feature to its original single location.
    await page.keyboard.press("Control+z");
    await expect(rows).toHaveCount(1);
    await expect(rows.getByTestId("feature-location")).toHaveText("0–30");
  } finally {
    await forceExit(app);
    rmSync(root, { recursive: true, force: true });
  }
});

test("a plain-text clipboard opens the dialog with the transfer disabled", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.recipient, 1);
    const primary = pane(page);
    await showSequence(primary);
    const featuresBefore = await info(page, "info-document-features");
    await writeClipboard(app, "ACGT");
    await clickResidue(primary, 20);
    await chooseEditCommand(page, "Paste");
    const dialog = page.getByTestId("insert-bases-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("insert-bases-transfer")).toBeDisabled();
    await expect(dialog.getByTestId("insert-bases-no-annotations")).toBeVisible();
    await dialog.getByTestId("insert-bases-insert").click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => info(page, "info-selection-caret")).not.toBe("absent");
    expect(await info(page, "info-document-features")).toBe(featuresBefore);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
