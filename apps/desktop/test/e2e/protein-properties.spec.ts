import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
 * Protein Properties E2E.
 *
 * A protein document cannot be created through the create channel (protein is
 * refused by design) and the pinned OVE adapter draws DNA only, so this spec
 * opens a temporary protein FASTA whose header names the molecule. The shell
 * keeps that document open and inspectable: it has a tab, an Info panel and a
 * named surface refusal instead of an OVE mount.
 *
 * The numbers come from the real in-process `protein-properties` operation. The
 * peptide is human insulin chain B (30 aa, 2 C, 2 Y, first residue F), whose
 * Biopython-derived values the science tests already pin.
 *
 * The selection column is always empty here, and that is a shell fact rather
 * than a dialog bug: `document-store.ts` publishes a selection only for a
 * surface mounted by the OVE adapter, and a protein document has no surface
 * (search is DNA-only too). The populated column, a 5..25 span of the same
 * peptide against the same operation, is proven by
 * `test/unit/protein-properties-model.test.ts`; this spec proves the column is
 * labelled and honestly empty when no selection exists.
 */
// The protein case opens the dialog three times (whole, pH, selection), which
// does not fit the suite default on a loaded runner.
test.describe.configure({ timeout: 120_000 });

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "protein-properties-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const INSULIN_B = "FVNQHLCGSHLVEALYLVCGERGFFYTPKT";

const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly proteinTarget: string;
  readonly dnaTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-protein-properties-"));
  const proteinTarget = path.join(root, "insulin_b.fasta");
  // `protein` is a header molecule token, so the FASTA reader builds a protein
  // document instead of treating the amino acids as DNA ambiguity codes.
  writeFileSync(proteinTarget, `>insulin_b protein\n${INSULIN_B}\n`);
  const dnaTarget = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, dnaTarget);
  return { root, userDataDir: path.join(root, "user-data"), proteinTarget, dnaTarget };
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
  expectedTabs: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

function proteinPropertiesItem(page: Page) {
  return page
    .getByRole("menu", { name: "Tools menu" })
    .getByRole("menuitem", { name: /Show Protein Properties/u });
}

async function openToolsMenu(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
}

async function openProteinProperties(page: Page): Promise<void> {
  await openToolsMenu(page);
  const item = proteinPropertiesItem(page);
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("protein-properties-dialog")).toBeVisible();
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

interface DocumentFacts {
  readonly tabs: number;
  readonly name: string;
  readonly molecule: string;
  readonly revision: string;
  readonly dirty: string;
  readonly history: string;
}

/** Facts the read-only view must leave untouched. */
async function documentFacts(page: Page): Promise<DocumentFacts> {
  return {
    tabs: await page.getByTestId("document-tab").count(),
    name: await infoText(page, "info-document-name"),
    molecule: await infoText(page, "info-document-molecule"),
    revision: await infoText(page, "info-document-revision"),
    dirty: await infoText(page, "info-document-dirty"),
    history: await infoText(page, "info-document-history"),
  };
}

function row(page: Page, id: string) {
  return page.getByTestId(`protein-properties-row-${id}`);
}

function whole(page: Page, id: string) {
  return page.getByTestId(`protein-properties-${id}-whole`);
}

function selection(page: Page, id: string) {
  return page.getByTestId(`protein-properties-${id}-selection`);
}

test("shows the whole-protein column, follows the pH and changes no revision", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.proteinTarget, 1);
    // The protein document is real and addressed even though no OVE surface mounts.
    await expect(page.getByTestId("info-document-molecule")).toHaveText(/protein/iu);
    await expect(page.locator('[data-testid^="ove-refusal-"]').first()).toContainText(
      "PROTEIN documents have no OVE surface yet",
    );
    // No OVE viewer exists for a protein document, so the viewer display rail
    // has no target and stays disabled with its named reason.
    const displayRail = page.getByRole("navigation", { name: "Viewer display tools" });
    await expect(displayRail.getByTestId("viewer-tool-features")).toBeDisabled();
    await expect(displayRail.getByTestId("viewer-tool-locations")).toBeDisabled();
    const before = await documentFacts(page);
    expect(before.molecule).toMatch(/protein/iu);
    expect(before.revision).toBe("0");

    await openProteinProperties(page);
    const dialog = page.getByTestId("protein-properties-dialog");
    await expect(dialog.getByRole("heading", { name: "Protein Properties" })).toBeVisible();
    await expect(dialog.getByTestId("protein-properties-document")).toContainText(
      "30 residues, PROTEIN",
    );
    await expect(dialog.getByTestId("protein-properties-scope-summary")).toContainText(
      "whole protein only (no range selected)",
    );

    // Both columns exist; without a selection the second column is empty.
    await expect(dialog.getByRole("columnheader", { name: "Whole protein" }).first()).toBeVisible();
    await expect(dialog.getByRole("columnheader", { name: "Selection" }).first()).toBeVisible();
    await expect(row(page, "length")).toContainText("30 aa");
    await expect(selection(page, "length")).toHaveText("—");
    await expect(row(page, "molecular-weight")).toContainText("3,429.92 Da");
    await expect(row(page, "molecular-weight")).toHaveAttribute("data-whole", "3429.9208");
    await expect(row(page, "monoisotopic-molecular-weight")).toContainText("3,427.68 Da");
    await expect(row(page, "extinction-reduced")).toContainText("2,980 M⁻¹ cm⁻¹");
    await expect(row(page, "extinction-oxidized")).toContainText("3,105 M⁻¹ cm⁻¹");
    await expect(whole(page, "absorbance-reduced")).toHaveText("0.87");
    await expect(whole(page, "absorbance-oxidized")).toHaveText("0.91");
    await expect(whole(page, "isoelectric-point")).toHaveText("6.90");
    await expect(row(page, "isoelectric-point")).toHaveAttribute("data-whole", "6.903736114501953");
    await expect(row(page, "charge")).toContainText("Charge at pH 7.0");
    await expect(whole(page, "charge")).toHaveText("-0.08");
    await expect(row(page, "charge")).toHaveAttribute("data-whole", "-0.08273806845012688");

    // The composition table carries all 20 residues; insulin B has 2 C and 0 W.
    const composition = page.getByTestId("protein-properties-composition");
    await expect(composition.locator("tbody tr")).toHaveCount(20);
    const alanine = composition.getByTestId("protein-properties-composition-A");
    await expect(alanine.getByRole("rowheader")).toHaveText("A");
    await expect(alanine.getByRole("cell").nth(0)).toHaveText("Ala");
    await expect(alanine.getByRole("cell").nth(1)).toHaveText("Alanine");
    await expect(alanine.getByRole("cell").nth(2)).toHaveText("1");
    await expect(alanine.getByRole("cell").nth(3)).toHaveText("3.3%");
    await expect(alanine.getByRole("cell").nth(4)).toHaveText("—");
    const cysteine = composition.getByTestId("protein-properties-composition-C");
    await expect(cysteine.getByRole("cell").nth(2)).toHaveText("2");
    await expect(cysteine.getByRole("cell").nth(3)).toHaveText("6.7%");
    const tryptophan = composition.getByTestId("protein-properties-composition-W");
    await expect(tryptophan.getByRole("cell").nth(2)).toHaveText("0");
    await expect(tryptophan.getByRole("cell").nth(3)).toHaveText("0.0%");
    const valine = composition.getByTestId("protein-properties-composition-V");
    await expect(valine.getByRole("cell").nth(2)).toHaveText("3");
    await expect(valine.getByRole("cell").nth(3)).toHaveText("10.0%");

    // The pH control re-queries the science: the charge moves, the pI does not.
    const ph = dialog.getByTestId("protein-properties-ph");
    await expect(ph).toHaveValue("7");
    await ph.selectOption("5");
    await expect(row(page, "charge")).toContainText("Charge at pH 5.0");
    await expect(whole(page, "charge")).toHaveText("2.28");
    await expect(row(page, "charge")).toHaveAttribute("data-whole", "2.2810491624668625");
    await expect(whole(page, "isoelectric-point")).toHaveText("6.90");
    await ph.selectOption("10");
    await expect(whole(page, "charge")).toHaveText("-4.32");
    await expect(row(page, "charge")).toHaveAttribute("data-whole", "-4.324733527255599");

    // Escape closes it; the Close button works too.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await openProteinProperties(page);
    await dialog.getByRole("button", { name: "Close" }).first().click();
    await expect(dialog).toHaveCount(0);

    // Reopening shows the same whole-protein column. No selection can be made on
    // a document with no mounted surface, so every selection cell stays empty
    // instead of echoing the whole protein as a fake second column.
    await openProteinProperties(page);
    await expect(dialog.getByTestId("protein-properties-scope-summary")).toContainText(
      "whole protein only (no range selected)",
    );
    for (const id of ["length", "molecular-weight", "isoelectric-point", "charge"]) {
      await expect(selection(page, id)).toHaveText("—");
    }
    const firstCompositionRow = page
      .getByTestId("protein-properties-composition")
      .locator("tbody tr")
      .first();
    await expect(firstCompositionRow.getByRole("cell").nth(4)).toHaveText("—");
    await expect(firstCompositionRow.getByRole("cell").nth(5)).toHaveText("—");

    await expect(dialog.getByTestId("protein-properties-limits")).toContainText(
      "Coloring schemes and export",
    );
    await expect(dialog.getByTestId("protein-properties-limits")).toContainText("read-only");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // No revision, dirty state or History entry was created by any of it.
    expect(await documentFacts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses the command for a DNA document", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget, 1);
    await expect(page.getByTestId("info-document-molecule")).toHaveText(/dna/iu);

    await openToolsMenu(page);
    const item = proteinPropertiesItem(page);
    await expect(item).toHaveAttribute("data-availability", "unavailable");
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toHaveAttribute("title", "Open a protein document first");
    await expect(item).toContainText("Unavailable");

    // Activating an unavailable command is a no-op, never a dialog. The item
    // carries `aria-disabled`, so dispatch the activation the click handler
    // would receive instead of asking Playwright to click a disabled control.
    await item.dispatchEvent("click");
    await expect(page.getByTestId("protein-properties-dialog")).toHaveCount(0);
    // The unavailable guard returns before activating anything, so the menu
    // stays open for the user to pick another command.
    await expect(page.getByRole("menu", { name: "Tools menu" })).toHaveCount(1);

    // The DNA calculations command stays available for the same document; the
    // Tools menu is still open after the refused activation.
    const dnaItem = page
      .getByRole("menu", { name: "Tools menu" })
      .getByRole("menuitem", { name: /Show DNA Calculations/u });
    await expect(dnaItem).toHaveAttribute("data-availability", "available");
    await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
