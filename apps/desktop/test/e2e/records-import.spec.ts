import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
 * G12b import hook-up E2E: one multi-record file becomes N tabs, and a GFF3
 * track becomes one revision of imported features.
 *
 * Everything runs against the real Electron renderer, the real core authority
 * and the real `packages/formats` readers. The only seam is the documented
 * next-path provider, so record parsing, the record chooser, session creation,
 * the compound command and its undo are all real.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "records-import-e2e";

/**
 * Three FASTA records, the middle one carrying residues the reader refuses.
 * A good record after a bad one proves the file is not truncated at the first
 * failure.
 */
const MULTI_RECORD_FASTA =
  ">first dna record\nACGTACGTACGT\n>bad dna record\nACGT????\n>third dna record\nTTTTGGGG\n";

/** Two features on `first`: one forward, one reverse, one line each. */
const TRACK_GFF3 =
  "##gff-version 3\n" +
  "first\tOpenGene\tCDS\t1\t4\t.\t+\t0\tID=cds1\n" +
  "first\tOpenGene\tmisc_feature\t5\t8\t.\t-\t.\tID=f2\n";

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly multi: string;
  readonly single: string;
  readonly track: string;
  readonly unmatched: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-records-import-"));
  const multi = path.join(root, "many.fasta");
  const single = path.join(root, "single.fasta");
  const track = path.join(root, "features.gff3");
  const unmatched = path.join(root, "unmatched.gff3");
  writeFileSync(multi, MULTI_RECORD_FASTA);
  writeFileSync(single, ">fourth dna record\nGGGGCCCC\n");
  writeFileSync(track, TRACK_GFF3);
  writeFileSync(unmatched, "##gff-version 3\nother\tOpenGene\tCDS\t1\t4\t.\t+\t0\tID=none\n");
  return { root, userDataDir: path.join(root, "user-data"), multi, single, track, unmatched };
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

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", {
    name: item,
  });
}

async function infoCount(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

test("opens the chosen records from a multi-record file and imports one GFF3 track as one revision", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    // File ▸ Open inspects the file and shows the records instead of refusing it.
    await setNextOpenPath(app, workspace.multi);
    await page.getByRole("button", { name: "Open File" }).click();

    const chooser = page.getByTestId("record-chooser");
    await expect(chooser).toBeVisible();
    await expect(chooser).toContainText("many.fasta");
    await expect(chooser).toContainText("2 readable records");
    await expect(chooser).toContainText("1 record(s) the reader refused");
    await expect(page.getByTestId("record-row-0")).toContainText("first");
    await expect(page.getByTestId("record-row-2")).toContainText("third");
    await expect(page.getByTestId("record-row-1")).toHaveCount(0);
    const failure = page.getByTestId("record-failure-1");
    await expect(failure).toContainText("codec.fasta.");
    // Both readable records start ticked.
    await expect(page.getByTestId("record-checkbox-0")).toBeChecked();
    await expect(page.getByTestId("record-checkbox-2")).toBeChecked();

    await page.getByTestId("record-chooser-open").click();
    await expect(chooser).toBeHidden();

    // N tabs, first ticked record selected, both named by their FASTA records.
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    const tabs = page.getByTestId("document-tab");
    await expect(tabs.nth(0)).toContainText("first");
    await expect(tabs.nth(1)).toContainText("third");
    await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
    expect(await infoCount(page, "info-document-length")).toContain("12");
    expect(await infoCount(page, "info-document-revision")).toBe("0");
    // A multi-record source is never the save target of one of its records:
    // the record starts pathless and unsaved, so Save must ask for a target.
    await expect(tabs.nth(0).getByTestId("document-tab-dirty")).toHaveAttribute(
      "data-dirty",
      "true",
    );

    // Features ▸ Import Features…: the GFF3 names `first`, so both features
    // land on the active document as ONE revision.
    await setNextOpenPath(app, workspace.track);
    const importItem = await menuItem(page, "Features", /^Import Features/);
    await expect(importItem).toHaveAttribute("data-availability", "available");
    await importItem.click();

    await expect(page.getByTestId("status-message")).toContainText(
      "Imported 2 feature(s) from features.gff3 as 1 revision(s)",
    );
    expect(await infoCount(page, "info-document-revision")).toBe("1");
    expect(await infoCount(page, "info-document-features")).toBe("2");

    await page.getByRole("tab", { name: "Features", exact: true }).click();
    const rows = page.getByTestId("features-table").getByTestId("features-table-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText("cds1");
    await expect(rows.nth(1)).toContainText("f2");

    // One undo removes the whole group: it was one compound command.
    await page.keyboard.press("Control+z");
    expect(await infoCount(page, "info-document-features")).toBe("0");
    expect(await infoCount(page, "info-document-revision")).toBe("2");

    // A track that names no open document is refused by name, not applied.
    await setNextOpenPath(app, workspace.unmatched);
    const again = await menuItem(page, "Features", /^Import Features/);
    await again.click();
    // The reader refuses an unresolvable sequence id by name before any group
    // exists, so the message names the id and the documents it could not match.
    await expect(page.getByTestId("status-message")).toContainText(
      'sequence id "other" matches no target document',
    );
    expect(await infoCount(page, "info-document-features")).toBe("0");

    // The untouched sibling record is still its own tab with its own content.
    await tabs.nth(1).click();
    expect(await infoCount(page, "info-document-length")).toContain("8");
    expect(await infoCount(page, "info-document-revision")).toBe("0");
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});

function removeWorkspace(workspace: Workspace): void {
  rmSync(workspace.root, { recursive: true, force: true });
}

test("closes one tab from its own close button and keeps the sibling", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await setNextOpenPath(app, workspace.multi);
    await page.getByRole("button", { name: "Open File" }).click();
    await page.getByTestId("record-chooser-open").click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);

    // Each document tab carries its own close control, named after the tab and
    // outside the tab order. Roving focus still moves between the tabs.
    const closeButtons = page.getByTestId("document-tab-close");
    await expect(closeButtons).toHaveCount(2);
    await expect(closeButtons.first()).toHaveAccessibleName("Close first");
    await expect(closeButtons.first()).toHaveAttribute("tabindex", "-1");
    const tabs = page.getByTestId("document-tab");
    await tabs.first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(tabs.nth(1)).toBeFocused();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");

    // Imported records are pathless and cannot close with Recovery. Save the
    // target tab as a project first so this test isolates background-tab close.
    await setNextSavePath(app, path.join(workspace.root, "second-record.sdna"));
    await (await menuItem(page, "File", "Save As…")).click();
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
    await tabs.first().focus();
    await page.keyboard.press("Home");
    await expect(tabs.first()).toBeFocused();

    // Closing the second, background tab targets that tab, not the active one:
    // the first record keeps the selection and its own session.
    await closeButtons.nth(1).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab")).toContainText("first");
    await expect(page.getByTestId("document-tab")).toHaveAttribute("aria-selected", "true");
    expect(await infoCount(page, "info-document-length")).toContain("12");

    // Opening a third record makes it active; closing it from its own control
    // activates the surviving document rather than leaving a stale view.
    await setNextOpenPath(app, workspace.single);
    await page.getByRole("button", { name: "Open File" }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(page.getByTestId("document-tab").nth(1)).toContainText("fourth");
    await expect(page.getByTestId("document-tab").nth(1)).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("document-tab-close").nth(1).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(1);
    await expect(page.getByTestId("document-tab")).toContainText("first");
    await expect(page.getByTestId("document-tab")).toHaveAttribute("aria-selected", "true");
    expect(await infoCount(page, "info-document-length")).toContain("12");

    await setNextSavePath(app, path.join(workspace.root, "first-record.sdna"));
    await (await menuItem(page, "File", "Save As…")).click();
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");

    // Ctrl+W closes the remaining tab and shows the empty state.
    await page.keyboard.press("Control+w");
    await expect(page.getByTestId("document-tab")).toHaveCount(0);
    await expect(page.getByTestId("document-tabs-empty")).toContainText("No documents open");
  } finally {
    await forceExit(app);
    removeWorkspace(workspace);
  }
});
