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
 * DNA calculations dialog E2E.
 *
 * The flow runs against the real Electron renderer and the real
 * `@slapgene/science` `dna-calculations` operation called in-process by the
 * renderer. The only seam is the documented main-process open-dialog path
 * provider. The whole-molecule numbers come from the committed pUC19 GenBank
 * fixture copied into a temporary workspace; the ambiguity document is a
 * temporary FASTA. No shipped fixture is modified.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "dna-calculations-e2e";
const PUC19_FIXTURE = path.resolve(__dirname, "../../../../tests/data/pUC19.gb");
const PUC19_LENGTH = 2686;
/** The fixture's first 100 bases: unique on both strands, so search selects one range. */
const PUC19_FIRST_100 =
  "TCGCGCGTTTCGGTGATGACGGTGAAAACCTCTGACACATGCAGCTCCCGGAGACGGTCACAGCTTGTCTGTAAGCGGATGCCGGGAGCAGACAAGCCCG";

/** Match the shared fixture's documented window sizes for this spec too. */
const WINDOW_SIZE_OVERRIDE =
  process.env.SLAPGENE_E2E_WINDOW_SIZE === "minimum"
    ? { width: 960, height: 640 }
    : process.env.SLAPGENE_E2E_WINDOW_SIZE === "large"
      ? { width: 1600, height: 1000 }
      : null;

interface Workspace {
  readonly root: string;
  readonly userDataDir: string;
  readonly dnaTarget: string;
  readonly ambiguityTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-dna-calculations-"));
  const dnaTarget = path.join(root, "pUC19.gb");
  copyFileSync(PUC19_FIXTURE, dnaTarget);
  const ambiguityTarget = path.join(root, "with_ambiguity.fasta");
  writeFileSync(ambiguityTarget, ">with_ambiguity\nACGTNNACGT\n");
  return { root, userDataDir: path.join(root, "user-data"), dnaTarget, ambiguityTarget };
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

async function openDnaCalculations(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Tools menu" })
    .getByRole("menuitem", { name: "Show DNA Calculations…" });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("dna-calculations-dialog")).toBeVisible();
}

async function infoText(page: Page, testId: string): Promise<string> {
  return (await page.getByTestId(testId).textContent())?.trim() ?? "";
}

interface DocumentFacts {
  readonly tabs: number;
  readonly name: string;
  readonly revision: string;
  readonly dirty: string;
  readonly history: string;
}

/** Facts the calculations must leave untouched; the dialog is not a document edit. */
async function documentFacts(page: Page): Promise<DocumentFacts> {
  return {
    tabs: await page.getByTestId("document-tab").count(),
    name: await infoText(page, "info-document-name"),
    revision: await infoText(page, "info-document-revision"),
    dirty: await infoText(page, "info-document-dirty"),
    history: await infoText(page, "info-document-history"),
  };
}

async function selectMotif(page: Page, motif: string): Promise<void> {
  await page.keyboard.press("Control+f");
  await expect(page.getByTestId("find-bar")).toBeVisible();
  await page.getByTestId("find-input").fill(motif);
  await expect(page.getByTestId("find-count")).not.toHaveText("No matches");
  await expect(page.getByTestId("info-selection-length")).toHaveText(String(motif.length));
  await page.getByTestId("find-close").click();
  await expect(page.getByTestId("find-bar")).toHaveCount(0);
}

function row(page: Page, id: string) {
  return page.getByTestId(`dna-calculations-${id}`);
}

test("calculates pUC19 whole-molecule and selection values and follows the strandedness toggle", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.dnaTarget, 1);
    const before = await documentFacts(page);
    expect(before.revision).toBe("0");

    await openDnaCalculations(page);
    const dialog = page.getByTestId("dna-calculations-dialog");
    await expect(dialog.getByRole("heading", { name: "DNA Calculations" })).toBeVisible();
    await expect(dialog.getByTestId("dna-calculations-document")).toContainText("2,686 bases");
    await expect(dialog.getByTestId("dna-calculations-document")).toContainText("DNA");
    await expect(dialog.getByTestId("dna-calculations-document")).toContainText("circular");
    await expect(dialog.getByTestId("dna-calculations-document")).toContainText(
      "no range selected",
    );
    await expect(dialog.getByTestId("dna-calculations-scope-molecule")).toBeChecked();
    await expect(dialog.getByTestId("dna-calculations-double-stranded")).toBeChecked();

    // The committed pUC19 sequence: 2,686 bp, A 667, C 675, G 685, T 659.
    await expect(row(page, "length")).toContainText("2,686 bp");
    await expect(row(page, "length")).toHaveAttribute("data-value", String(PUC19_LENGTH));
    await expect(row(page, "a")).toContainText("667");
    await expect(row(page, "c")).toContainText("675");
    await expect(row(page, "g")).toContainText("685");
    await expect(row(page, "t")).toContainText("659");
    await expect(row(page, "other")).toContainText("0");
    await expect(row(page, "gc")).toHaveText(/50\.63%/u);
    await expect(row(page, "gc")).toHaveAttribute("data-value", "0.5063291139240507");
    await expect(row(page, "molecular-weight")).toContainText("1,659,679.27 Da");
    await expect(row(page, "molecular-weight")).toHaveAttribute("data-value", "1659679.2741999999");
    await expect(row(page, "pmol-per-ug")).toContainText("0.602526");
    await expect(row(page, "ug-per-pmol")).toContainText("1.65968");
    await expect(row(page, "a260")).toHaveText(/50 µg\/ml/u);
    await expect(dialog.getByTestId("dna-calculations-scope-summary")).toContainText(
      "double-stranded",
    );
    await expect(dialog.getByTestId("dna-calculations-scope-summary")).toContainText("circular");
    await expect(dialog.getByTestId("dna-calculations-mass-unavailable")).toHaveCount(0);

    // One strand halves the mass, changes the A260 constant and keeps the counts.
    await dialog.getByTestId("dna-calculations-double-stranded").uncheck();
    await expect(row(page, "molecular-weight")).toContainText("830,075.81 Da");
    await expect(row(page, "molecular-weight")).toHaveAttribute("data-value", "830075.8108");
    await expect(row(page, "pmol-per-ug")).toContainText("1.20471");
    await expect(row(page, "ug-per-pmol")).toContainText("0.830076");
    await expect(row(page, "a260")).toHaveText(/33 µg\/ml/u);
    await expect(row(page, "length")).toContainText("2,686 nt");
    await expect(row(page, "a")).toContainText("667");
    await expect(dialog.getByTestId("dna-calculations-scope-summary")).toContainText(
      "single-stranded",
    );
    await dialog.getByTestId("dna-calculations-double-stranded").check();
    await expect(row(page, "molecular-weight")).toContainText("1,659,679.27 Da");

    // Escape closes it, and the Ctrl+Shift+M shortcut reopens it.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.keyboard.press("Control+Shift+M");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // A 100-base range selection: A 22, C 28, G 32, T 18, GC 60.00 %.
    await selectMotif(page, PUC19_FIRST_100);
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    await page.keyboard.press("Control+Shift+M");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("dna-calculations-document")).toContainText("range 1–100");
    await dialog.getByTestId("dna-calculations-scope-selection").check();
    await expect(row(page, "length")).toContainText("100 bp");
    await expect(row(page, "length")).toHaveAttribute("data-value", "100");
    await expect(row(page, "a")).toContainText("22");
    await expect(row(page, "c")).toContainText("28");
    await expect(row(page, "g")).toContainText("32");
    await expect(row(page, "t")).toContainText("18");
    await expect(row(page, "gc")).toHaveText(/60\.00%/u);
    await expect(row(page, "molecular-weight")).toContainText("61,835.28 Da");
    await expect(row(page, "molecular-weight")).toHaveAttribute("data-value", "61835.2806");
    await expect(row(page, "pmol-per-ug")).toContainText("16.172");
    await expect(row(page, "ug-per-pmol")).toContainText("0.0618353");
    await expect(row(page, "a260")).toHaveText(/50 µg\/ml/u);
    await expect(dialog.getByTestId("dna-calculations-scope-summary")).toContainText(
      "selection 1–100",
    );
    await expect(dialog.getByTestId("dna-calculations-scope-summary")).toContainText(
      "linear sub-range",
    );

    // The selection also follows the toggle, and stays a linear fragment.
    await dialog.getByTestId("dna-calculations-double-stranded").uncheck();
    await expect(row(page, "molecular-weight")).toContainText("31,015.72 Da");
    await expect(row(page, "pmol-per-ug")).toContainText("32.2417");
    await expect(row(page, "ug-per-pmol")).toContainText("0.0310157");
    await expect(row(page, "a260")).toHaveText(/33 µg\/ml/u);

    // The slice states what it does not do instead of inventing a calculator.
    await expect(dialog.getByTestId("dna-calculations-unavailable")).toContainText(
      "concentration calculator",
    );
    await expect(dialog.getByTestId("dna-calculations-unavailable")).toContainText(
      "No editing, no export",
    );
    await expect(dialog.getByTestId("dna-calculations-unavailable")).toContainText("read-only");

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // The shortcut does not stack a second modal over a dialog that already owns
    // the workspace; only one aria-modal surface may be open at a time.
    await page.keyboard.press("Control+d");
    await expect(page.getByTestId("pcr-dialog")).toBeVisible();
    await page.keyboard.press("Control+Shift+M");
    await expect(page.getByTestId("dna-calculations-dialog")).toHaveCount(0);
    await expect(page.getByTestId("pcr-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("pcr-dialog")).toHaveCount(0);

    // Selecting a range and calculating changed no revision, dirty state or History.
    expect(await documentFacts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses the selection scope with nothing selected and shows an undefined mass as Unavailable", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.ambiguityTarget, 1);
    await openDnaCalculations(page);
    const dialog = page.getByTestId("dna-calculations-dialog");
    await expect(dialog.getByTestId("dna-calculations-document")).toContainText("10 bases");

    // Length, counts and GC stay defined for an ambiguity code.
    await expect(row(page, "length")).toContainText("10 bp");
    await expect(row(page, "a")).toContainText("2");
    await expect(row(page, "c")).toContainText("2");
    await expect(row(page, "g")).toContainText("2");
    await expect(row(page, "t")).toContainText("2");
    await expect(row(page, "other")).toContainText("2");
    await expect(row(page, "gc")).toHaveText(/40\.00%/u);

    // The legacy zero weight is Unavailable with its reason, not 0 Da.
    await expect(row(page, "molecular-weight")).toHaveText(/Unavailable/u);
    await expect(row(page, "molecular-weight")).toHaveAttribute("data-unavailable", "true");
    await expect(row(page, "pmol-per-ug")).toHaveText(/Unavailable/u);
    await expect(row(page, "ug-per-pmol")).toHaveText(/Unavailable/u);
    await expect(dialog.getByTestId("dna-calculations-mass-unavailable")).toContainText(
      "ambiguity",
    );
    await expect(dialog.getByTestId("dna-calculations-mass-unavailable")).toContainText(
      "rather than a fabricated number",
    );
    await expect(row(page, "a260")).toHaveText(/50 µg\/ml/u);

    // The Selection scope with no range selected is refused by name.
    await dialog.getByTestId("dna-calculations-scope-selection").check();
    await expect(dialog.getByTestId("dna-calculations-error-code")).toHaveText(
      "calculations.no-selection",
    );
    await expect(dialog.getByTestId("dna-calculations-error")).toContainText("one range selected");
    await expect(dialog.getByTestId("dna-calculations-table")).toHaveCount(0);

    // Returning to the whole molecule restores the report.
    await dialog.getByTestId("dna-calculations-scope-molecule").check();
    await expect(row(page, "length")).toContainText("10 bp");
    await expect(dialog.getByTestId("dna-calculations-error")).toHaveCount(0);
    await expect(dialog.getByTestId("dna-calculations-mass-unavailable")).toContainText(
      "Unavailable",
    );

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
