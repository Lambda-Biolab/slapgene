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
 * Edit ▸ Cut / Copy / Paste E2E.
 *
 * The shell owns the clipboard through the main process, so this spec reads the
 * real system clipboard from the Electron main process and asserts the document
 * consequences in core: residues, author revision and the History event count.
 * One paste must be one command and one undo must restore the exact sequence.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "selection-clipboard-e2e";
const DNA_FIXTURE = path.resolve(
  __dirname,
  "../../../../packages/formats/test/fixtures/annotated_preservation.dna",
);
const MALFORMED_FIXTURE = path.resolve(
  __dirname,
  "../../../../tests/rewrite/malformed/corpus/dna/truncated-header.dna",
);
const RESIDUES = 240;

interface Workspace {
  readonly root: string;
  readonly target: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-selection-clipboard-"));
  const target = path.join(root, "plasmid.dna");
  copyFileSync(DNA_FIXTURE, target);
  return { root, target };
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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function info(page: Page, testId: string): Promise<string> {
  const locator = page.getByTestId(testId);
  if ((await locator.count()) === 0) return "absent";
  return (await locator.first().textContent())?.trim() ?? "";
}

async function clipboardText(app: ElectronApplication): Promise<string> {
  return app.evaluate(({ clipboard }) => clipboard.readText());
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

async function openEditMenu(page: Page): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Edit menu" });
  await expect(menu).toBeVisible();
  return menu;
}

async function chooseEditCommand(page: Page, label: "Cut" | "Copy" | "Paste"): Promise<void> {
  const menu = await openEditMenu(page);
  await menu.getByRole("menuitem", { name: label, exact: true }).click();
}

/**
 * Confirm the Insert Bases dialog a paste opens. The clipboard spec is about
 * residues, undo and one History node, so it declines the annotation transfer
 * unless a caller asks for it.
 */
async function confirmInsertBases(page: Page, transfer = false): Promise<void> {
  const dialog = page.getByTestId("insert-bases-dialog");
  await expect(dialog).toBeVisible();
  if (!transfer) await dialog.getByTestId("insert-bases-transfer").uncheck();
  await dialog.getByTestId("insert-bases-insert").click();
  await expect(dialog).toHaveCount(0);
}

async function selectAll(page: Page, target: Locator): Promise<void> {
  await target.getByRole("tab", { name: "Sequence", exact: true }).click();
  await page.keyboard.press("Control+a");
  await expect.poll(async () => info(page, "info-selection-length")).toBe(String(RESIDUES));
}

test("Edit ▸ Copy and Paste are one core edit event and one undo", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    const primary = pane(page);
    await showSequence(primary);
    // With a DNA document open but no range, the toolbar agrees with the menu:
    // Cut/Copy wait for a selection while Paste already has its document.
    const toolbar = page.getByRole("toolbar", { name: "Document toolbar" });
    await expect(toolbar.getByRole("button", { name: "Cut, unavailable" })).toBeDisabled();
    await expect(toolbar.getByRole("button", { name: "Copy, unavailable" })).toBeDisabled();
    await expect(toolbar.getByRole("button", { name: "Paste", exact: true })).toBeEnabled();
    await selectAll(page, primary);

    // The menu entries are available only now: a range is selected and the
    // document is DNA. The old shell declared them unavailable unconditionally.
    const menu = await openEditMenu(page);
    for (const label of ["Cut", "Copy", "Paste"] as const) {
      await expect(
        menu.getByRole("menuitem", { name: label, exact: true }),
        `${label} availability`,
      ).toHaveAttribute("data-availability", "available");
      await expect(
        toolbar.getByRole("button", { name: label, exact: true }),
        `${label} toolbar availability`,
      ).toBeEnabled();
    }
    await page.keyboard.press("Escape");

    const revisionBefore = Number(await info(page, "info-document-revision"));
    const historyBefore = Number(await info(page, "info-document-history"));
    expect(historyBefore).toBe(0);

    await chooseEditCommand(page, "Copy");
    await expect
      .poll(async () => (await clipboardText(app)).length, { message: "clipboard residue count" })
      .toBe(RESIDUES);
    const copied = await clipboardText(app);
    expect(copied).toMatch(/^[ACGTRYSWKMBDHVN]+$/u);
    await expect(page.getByTestId("status-message")).toHaveText("Copied 240 residues");

    // A plain click replaces the document range with one caret; the paste must
    // insert there instead of replacing a range.
    await clickResidue(primary, 20);
    await expect.poll(async () => info(page, "info-selection-spans")).toBe("0");
    await expect.poll(async () => info(page, "info-selection-caret")).not.toBe("absent");

    await chooseEditCommand(page, "Paste");
    await confirmInsertBases(page);
    await expect
      .poll(async () => info(page, "info-document-length"), { message: "pasted length" })
      .toBe(`${String(RESIDUES * 2)} bp`);
    await expect
      .poll(async () => info(page, "info-document-revision"), { message: "paste revision" })
      .toBe(String(revisionBefore + 1));
    await expect
      .poll(async () => info(page, "info-document-history"))
      .toBe(String(historyBefore + 2));
    await expect(page.getByTestId("status-message")).toHaveText("Pasted 240 residues");

    await page.keyboard.press("Control+z");
    await expect
      .poll(async () => info(page, "info-document-length"), { message: "undo length" })
      .toBe(`${String(RESIDUES)} bp`);
    // The v2 root event and paste event are distinct. Undo itself is another
    // History-bearing transition; the residues return in one undo step.
    expect(Number(await info(page, "info-document-revision"))).toBeGreaterThanOrEqual(
      revisionBefore + 1,
    );
    await expect
      .poll(async () => info(page, "info-document-history"))
      .toBe(String(historyBefore + 3));

    // The same pair through the keyboard shortcuts, including the non-IUPAC
    // refusal: invalid text is named with its character and position and the
    // document is not touched.
    await selectAll(page, primary);
    await page.keyboard.press("Control+c");
    await expect.poll(async () => (await clipboardText(app)).length).toBe(RESIDUES);
    await clickResidue(primary, 20);
    await page.keyboard.press("Control+v");
    await confirmInsertBases(page);
    await expect
      .poll(async () => info(page, "info-document-length"))
      .toBe(`${String(RESIDUES * 2)} bp`);
    await page.keyboard.press("Control+z");
    await expect
      .poll(async () => info(page, "info-document-length"))
      .toBe(`${String(RESIDUES)} bp`);

    // The toolbar buttons call the same handlers as the menu and shortcuts.
    await selectAll(page, primary);
    await toolbar.getByRole("button", { name: "Copy", exact: true }).click();
    await expect.poll(async () => (await clipboardText(app)).length).toBe(RESIDUES);
    await clickResidue(primary, 20);
    await toolbar.getByRole("button", { name: "Paste", exact: true }).click();
    await confirmInsertBases(page);
    await expect
      .poll(async () => info(page, "info-document-length"))
      .toBe(`${String(RESIDUES * 2)} bp`);
    await page.keyboard.press("Control+z");
    await expect
      .poll(async () => info(page, "info-document-length"))
      .toBe(`${String(RESIDUES)} bp`);

    await writeClipboard(app, "AC GT5");
    await clickResidue(primary, 20);
    const lengthBeforeRefusal = await info(page, "info-document-length");
    const revisionBeforeRefusal = await info(page, "info-document-revision");
    const historyBeforeRefusal = await info(page, "info-document-history");
    await page.keyboard.press("Control+v");
    await expect(page.getByTestId("status-message")).toHaveText(
      'Paste refused: residue "5" at position 5 is not in the DNA IUPAC alphabet (A C G T R Y S W K M B D H V N)',
    );
    expect(await info(page, "info-document-length")).toBe(lengthBeforeRefusal);
    expect(await info(page, "info-document-revision")).toBe(revisionBeforeRefusal);
    expect(await info(page, "info-document-history")).toBe(historyBeforeRefusal);

    // The main process bounds the read before the text reaches the renderer.
    await writeClipboard(app, "A".repeat(100_001));
    await clickResidue(primary, 20);
    const lengthBeforeLarge = await info(page, "info-document-length");
    const revisionBeforeLarge = await info(page, "info-document-revision");
    const historyBeforeLarge = await info(page, "info-document-history");
    await page.keyboard.press("Control+v");
    await expect(page.getByTestId("status-message")).toHaveText(
      "Clipboard text is 100001 characters; the editor accepts at most 100000",
    );
    expect(await info(page, "info-document-length")).toBe(lengthBeforeLarge);
    expect(await info(page, "info-document-revision")).toBe(revisionBeforeLarge);
    expect(await info(page, "info-document-history")).toBe(historyBeforeLarge);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

/**
 * Clipboard feedback goes through the store's one status message. A later
 * open/save refusal must replace it instead of staying hidden behind a stale
 * "Copied ..." note.
 */
test("a later open refusal replaces the clipboard status message", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    const primary = pane(page);
    await showSequence(primary);
    await selectAll(page, primary);
    await chooseEditCommand(page, "Copy");
    await expect(page.getByTestId("status-message")).toHaveText("Copied 240 residues");

    await setNextOpenPath(app, MALFORMED_FIXTURE);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("status-message")).toContainText("could not be opened");
    await expect(page.getByTestId("status-message")).not.toHaveText("Copied 240 residues");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
