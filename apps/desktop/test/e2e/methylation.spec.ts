import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
 * Methylation edit E2E.
 *
 * The flow runs against the real Electron renderer, the real core authority and
 * the real in-process `@slapgene/science` `enzyme-site-search`. The committed
 * pUC19 GenBank fixture is copied into a temporary workspace, so no shipped
 * fixture is modified.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "methylation-e2e";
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
  readonly source: string;
  readonly project: string;
  readonly dna: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-methylation-"));
  const source = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, source);
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    source,
    project: path.join(root, "methylation_roundtrip.sdna"),
    dna: path.join(root, "methylation_roundtrip.dna"),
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

async function launch(workspace: Workspace): Promise<{
  readonly app: ElectronApplication;
  readonly page: Page;
}> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(workspace),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  if (WINDOW_SIZE_OVERRIDE !== null) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
    }, WINDOW_SIZE_OVERRIDE);
    await expect
      .poll(async () => page.evaluate(() => window.innerWidth))
      .toBeLessThanOrEqual(WINDOW_SIZE_OVERRIDE.width);
  }
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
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

async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextSavePath", target);
  await (await menuItem(page, "File", "Save As…")).click();
  await expect.poll(() => existsSync(target)).toBe(true);
}

async function closeActive(page: Page): Promise<void> {
  await page.keyboard.press("Control+w");
  await expect(page.getByTestId("document-tab")).toHaveCount(0);
}

async function openView(page: Page, name: string): Promise<void> {
  await page
    .getByRole("tablist", { name: "Document views" })
    .getByRole("tab", { name, exact: true })
    .click();
}

async function menuItem(page: Page, menu: string, item: RegExp | string): Promise<Locator> {
  await page.getByRole("menuitem", { name: menu, exact: true }).click();
  return page.getByRole("menu", { name: `${menu} menu` }).getByRole("menuitem", { name: item });
}

async function chooseMenuItem(page: Page, menu: string, item: RegExp): Promise<void> {
  const entry = await menuItem(page, menu, item);
  await expect(entry).toHaveAttribute("data-availability", "available");
  await entry.click();
}

interface Facts {
  readonly revision: string;
  readonly history: string;
  readonly dirty: string;
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      revision: text("info-document-revision"),
      history: text("info-document-history"),
      dirty: text("info-document-dirty"),
    };
  });
}

async function chooseEnzymes(page: Page, names: readonly string[]): Promise<void> {
  await chooseMenuItem(page, "Enzymes", /^Choose Enzymes/);
  const picker = page.getByTestId("enzyme-picker-dialog");
  await expect(picker).toBeVisible();
  // Start from an exact set: the session default is the catalog's 14 six-base
  // cutters, and this test's counts are for the two enzymes it names.
  await picker.getByTestId("enzyme-picker-select-none").click();
  const search = picker.getByTestId("enzyme-picker-search");
  for (const name of names) {
    await search.fill(name);
    await picker.getByRole("checkbox", { name: new RegExp(`^${name} \\(`) }).check();
  }
  await search.fill("");
  await picker.getByTestId("enzyme-picker-done").click();
  await expect(picker).toHaveCount(0);
}

async function openMethylation(page: Page): Promise<Locator> {
  await chooseMenuItem(page, "Enzymes", /^Edit Methylation/);
  const dialog = page.getByTestId("methylation-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Rows whose enzyme cell carries the blocked marker. */
function blockedEnzymeNames(page: Page) {
  return page.getByTestId("enzyme-name").filter({ hasText: "blocked by methylation" });
}

test("sets Dam methylation, previews blocked sites, refuses the digest and undoes/redoes", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);

    // Enzymes ▸ Edit Methylation… is enabled for a DNA document; the Enzymes
    // view is where the blocked marking is visible.
    await chooseEnzymes(page, ["MboI", "BamHI"]);
    await openView(page, "Enzymes");
    await expect(page.getByTestId("enzymes-summary")).toHaveText("16 sites for 2 selected enzymes");
    await expect(blockedEnzymeNames(page)).toHaveCount(0);

    const dialog = await openMethylation(page);
    await expect(dialog.getByTestId("methylation-document")).toContainText("SYNPUC19CV");
    await expect(dialog.getByTestId("methylation-document")).toContainText("2,686 bp");
    for (const key of ["dam", "dcm", "ecoki"]) {
      await expect(dialog.getByTestId(`methylation-${key}`)).not.toBeChecked();
    }
    await expect(dialog.getByTestId("methylation-preview")).toHaveText(
      "No catalog-enzyme site is blocked by this combination, across 30 sites for the 16-enzyme catalog.",
    );
    await expect(dialog.getByTestId("methylation-apply")).toBeDisabled();
    await expect(dialog.getByTestId("methylation-unchanged")).toContainText(
      "cannot add an empty History node",
    );
    await expect(dialog.getByTestId("methylation-effect")).toContainText(
      "a digest refuses a blocked cut",
    );
    await expect(dialog.getByTestId("methylation-effect")).toContainText("non-palindromic");
    await expect(dialog.getByTestId("methylation-format-note")).toContainText(
      "SnapGene .dna flags byte",
    );

    // Dam alone blocks 16 catalog sites on pUC19: the BamHI cut and all 15 MboI
    // sites. The count is the science operation's, not a local scan.
    await dialog.getByTestId("methylation-dam").check();
    await expect(dialog.getByTestId("methylation-preview")).toHaveText(
      "16 blocked sites of 30 catalog sites for the 16-enzyme catalog (BamHI, MboI).",
    );
    await expect(dialog.getByTestId("methylation-apply")).toBeEnabled();
    const before = await facts(page);
    await dialog.getByTestId("methylation-apply").click();
    await expect(dialog).toHaveCount(0);

    // The first mutation creates the Initial root and its command event.
    const applied = await facts(page);
    expect(applied.revision).toBe(String(Number(before.revision) + 1));
    expect(applied.history).toBe(String(Number(before.history) + (before.history === "" ? 2 : 1)));
    expect(applied.dirty).toBe("unsaved changes");
    await expect(page.getByTestId("enzymes-summary")).toHaveText(
      "16 sites for 2 selected enzymes · 16 blocked by methylation",
    );
    await expect(blockedEnzymeNames(page)).toHaveCount(16);

    // Reopening the dialog shows the stored flags and the same preview.
    const reopened = await openMethylation(page);
    await expect(reopened.getByTestId("methylation-dam")).toBeChecked();
    await expect(reopened.getByTestId("methylation-dcm")).not.toBeChecked();
    await expect(reopened.getByTestId("methylation-ecoki")).not.toBeChecked();
    await expect(reopened.getByTestId("methylation-preview")).toContainText(
      "16 blocked sites of 30 catalog sites",
    );
    // A no-op Apply cannot add a History node: the button is disabled and
    // closing changes nothing.
    await expect(reopened.getByTestId("methylation-apply")).toBeDisabled();
    await expect(reopened.getByTestId("methylation-unchanged")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(reopened).toHaveCount(0);
    expect((await facts(page)).history).toBe(applied.history);
    expect((await facts(page)).revision).toBe(applied.revision);

    // The digest refuses the blocked BamHI/MboI cuts; it never cuts through.
    await chooseMenuItem(page, "Actions", /^Digest into Fragments/);
    const digest = page.getByTestId("digest-dialog");
    await expect(digest).toBeVisible();
    await expect(digest.getByTestId("digest-error-code")).toHaveText("digest.methylation-blocked");
    await expect(digest.getByTestId("digest-error")).toContainText(
      "dam methylation blocks 16 cut(s) for BamHI, MboI",
    );
    await digest.getByRole("button", { name: "Cancel" }).click();
    await expect(digest).toHaveCount(0);

    // Undo restores the flags and the unblocked Enzymes view; redo restores both.
    await page.keyboard.press("Control+z");
    await expect(page.getByTestId("enzymes-summary")).toHaveText("16 sites for 2 selected enzymes");
    await expect(blockedEnzymeNames(page)).toHaveCount(0);
    const undone = await openMethylation(page);
    await expect(undone.getByTestId("methylation-dam")).not.toBeChecked();
    await expect(undone.getByTestId("methylation-preview")).toContainText(
      "No catalog-enzyme site is blocked",
    );
    await page.keyboard.press("Escape");
    await expect(undone).toHaveCount(0);

    await page.keyboard.press("Control+Shift+z");
    await expect(page.getByTestId("enzymes-summary")).toHaveText(
      "16 sites for 2 selected enzymes · 16 blocked by methylation",
    );
    await expect(blockedEnzymeNames(page)).toHaveCount(16);
    const redone = await openMethylation(page);
    await expect(redone.getByTestId("methylation-dam")).toBeChecked();
    await page.keyboard.press("Escape");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("round-trips all three flags through .sdna and refuses .dna with History", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    await openFile(page, app, workspace.source);
    const dialog = await openMethylation(page);
    await dialog.getByTestId("methylation-dam").check();
    await dialog.getByTestId("methylation-dcm").check();
    await dialog.getByTestId("methylation-ecoki").check();
    await expect(dialog.getByTestId("methylation-preview")).toHaveText(
      "21 blocked sites of 30 catalog sites for the 16-enzyme catalog (BamHI, MboI, EcoRII).",
    );
    const before = await facts(page);
    await dialog.getByTestId("methylation-apply").click();
    await expect(dialog).toHaveCount(0);
    // The first mutation creates the Initial root and one methylation event.
    expect((await facts(page)).history).toBe(
      String(Number(before.history) + (before.history === "" ? 2 : 1)),
    );

    const assertFlagsOnReopen = async (source: string): Promise<void> => {
      await openFile(page, app, source);
      await openView(page, "Enzymes");
      const roundTripped = await openMethylation(page);
      await expect(roundTripped.getByTestId("methylation-dam")).toBeChecked();
      await expect(roundTripped.getByTestId("methylation-dcm")).toBeChecked();
      await expect(roundTripped.getByTestId("methylation-ecoki")).toBeChecked();
      await expect(roundTripped.getByTestId("methylation-preview")).toContainText(
        "21 blocked sites of 30 catalog sites",
      );
      await page.keyboard.press("Escape");
      await expect(roundTripped).toHaveCount(0);
    };

    // .sdna is the lossless container.
    await saveAs(page, app, workspace.project);
    await closeActive(page);
    await assertFlagsOnReopen(workspace.project);

    // Flat .dna cannot represent History v2 and must refuse without writing.
    const existingDna = Buffer.from("preserve existing DNA bytes\n");
    writeFileSync(workspace.dna, existingDna);
    await setSeamPath(app, "setNextSavePath", workspace.dna);
    await (await menuItem(page, "File", "Save As…")).click();
    await expect(page.getByTestId("status-message")).toContainText(
      "SnapGene .dna saving does not yet support History schema v2",
    );
    expect(readFileSync(workspace.dna).equals(existingDna)).toBe(true);
    await expect(page.getByTestId("info-document-dirty")).toHaveText("saved");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
