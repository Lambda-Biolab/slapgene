import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
 * R6h RNA secondary-structure view E2E.
 *
 * The flow runs against the real Electron renderer and the real
 * `@slapgene/science` `rna-fold` operation called in-process by the renderer.
 * The only seam is the documented main-process open-dialog path provider.
 * Documents are temporary FASTA files in the workspace, so no shipped fixture is
 * modified and nothing is added under `tests/ove`.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r6h-rna-fold-e2e";
const HAIRPIN = "GGGAAACCC";
const LONG_LENGTH = 200;
const LONG_OFFSET = 20;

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
  readonly hairpinTarget: string;
  readonly longTarget: string;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r6h-"));
  const hairpinTarget = path.join(root, "rna_fold_hairpin.fasta");
  const longTarget = path.join(root, "rna_fold_long.fasta");
  writeFileSync(hairpinTarget, `>rna_fold_hairpin\n${HAIRPIN}\n`);
  writeFileSync(
    longTarget,
    `>rna_fold_long\n${"A".repeat(LONG_OFFSET)}${HAIRPIN}${"T".repeat(
      LONG_LENGTH - LONG_OFFSET - HAIRPIN.length,
    )}\n`,
  );
  return { root, userDataDir: path.join(root, "user-data"), hairpinTarget, longTarget };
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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function openRnaFold(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Tools menu" })
    .getByRole("menuitem", { name: "Fold RNA Secondary Structure…" });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("rna-fold-dialog")).toBeVisible();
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

/** Facts the fold tool must leave untouched; folding is not a document edit. */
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

test("folds GGGAAACCC into the committed arc diagram and leaves the document untouched", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.hairpinTarget);
    const before = await documentFacts(page);
    expect(before.tabs).toBe(1);
    expect(before.revision).toBe("0");

    await openRnaFold(page);
    const dialog = page.getByTestId("rna-fold-dialog");
    await expect(
      dialog.getByRole("heading", { name: "Fold RNA Secondary Structure" }),
    ).toBeVisible();
    await expect(dialog.getByTestId("rna-fold-document")).toContainText("whole document");
    await expect(dialog.getByTestId("rna-fold-document")).toContainText("9 bases");

    // The corpus anchor: dot-bracket, energy, three arcs and three pair rows.
    await expect(dialog.getByTestId("rna-fold-dot-bracket")).toHaveText("(((...)))");
    await expect(dialog.getByTestId("rna-fold-energy")).toHaveText("-1.2 kcal/mol");
    await expect(dialog.getByTestId("rna-fold-energy")).toHaveAttribute("data-energy", "-1.2");
    await expect(dialog.getByTestId("rna-fold-pair-count")).toHaveText("3");
    await expect(dialog.getByTestId("rna-fold-arc")).toHaveCount(3);
    await expect(dialog.getByTestId("rna-fold-base")).toHaveCount(9);
    await expect(dialog.getByTestId("rna-fold-pair-row")).toHaveCount(3);
    const bases = dialog.getByTestId("rna-fold-base");
    await expect(bases.first()).toHaveAttribute("data-base", "G");
    await expect(bases.first()).toHaveText("G");
    await expect(bases.last()).toHaveAttribute("data-base", "C");
    await expect(bases.last()).toHaveText("C");
    const firstPair = dialog.getByTestId("rna-fold-pair-row").first();
    await expect(firstPair).toHaveAttribute("data-left", "1");
    await expect(firstPair).toHaveAttribute("data-right", "9");
    await expect(firstPair).toContainText("1");
    await expect(firstPair).toContainText("9");
    await expect(firstPair).toContainText("G");
    await expect(firstPair).toContainText("C");

    // The fixed viewBox is the same at both supported window sizes.
    await expect(dialog.getByTestId("rna-fold-figure")).toHaveAttribute("viewBox", "0 0 560 96");
    await expect
      .poll(async () => {
        const box = await dialog.getByTestId("rna-fold-figure").boundingBox();
        return box !== null && box.width > 0 && box.height > 0;
      })
      .toBe(true);
    const overflow = await dialog
      .getByTestId("rna-fold-dot-bracket-wrapper")
      .evaluate((element) => getComputedStyle(element).overflowX);
    expect(overflow).toBe("auto");

    // The slice states its model and limits instead of inventing confidence.
    await expect(dialog.getByTestId("rna-fold-unavailable")).toContainText("seqfold-derived");
    await expect(dialog.getByTestId("rna-fold-unavailable")).toContainText("not parity");
    await expect(dialog.getByTestId("rna-fold-unavailable")).toContainText("Pseudoknots");
    await expect(dialog.getByTestId("rna-fold-unavailable")).toContainText("maxLength");
    await expect(dialog.getByTestId("rna-fold-unavailable")).toContainText("Phred");
    await expect(dialog.getByTestId("rna-fold-unavailable")).toContainText("T treated as U");
    await expect(dialog.getByTestId("rna-fold-unavailable")).toContainText("read-only");

    // Escape closes it; the Tools command can open it again.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await openRnaFold(page);
    await expect(page.getByTestId("rna-fold-dot-bracket")).toHaveText("(((...)))");

    expect(await documentFacts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("refuses an unselected 200-base document, then folds a 9-base selection and keeps History", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.longTarget);
    const before = await documentFacts(page);
    expect(before.tabs).toBe(1);
    expect(before.revision).toBe("0");
    expect(before.dirty).toBe("saved");

    // No selection and 200 bases: the operation names the refusal, and the UI
    // tells the user exactly what to select.
    await openRnaFold(page);
    const dialog = page.getByTestId("rna-fold-dialog");
    await expect(dialog.getByTestId("rna-fold-error-code")).toHaveText(
      "science.rna-fold.sequence-too-long",
    );
    await expect(dialog.getByTestId("rna-fold-error")).toContainText("150");
    await expect(dialog.getByTestId("rna-fold-select-hint")).toContainText(
      "Select at most 150 bases",
    );
    await expect(dialog.getByTestId("rna-fold-figure")).toHaveCount(0);
    await expect(dialog.getByTestId("rna-fold-dot-bracket")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // Finding the motif writes a core range selection only, so the refusal
    // becomes a fold of exactly those nine bases.
    await selectMotif(page, HAIRPIN);
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    expect(await infoText(page, "info-selection-list")).toContain(
      `range ${String(LONG_OFFSET)}–${String(LONG_OFFSET + HAIRPIN.length)}`,
    );

    await openRnaFold(page);
    await expect(dialog.getByTestId("rna-fold-document")).toContainText("selection 21–29");
    await expect(dialog.getByTestId("rna-fold-document")).toContainText("9 bases");
    await expect(dialog.getByTestId("rna-fold-dot-bracket")).toHaveText("(((...)))");
    await expect(dialog.getByTestId("rna-fold-energy")).toHaveText("-1.2 kcal/mol");
    await expect(dialog.getByTestId("rna-fold-arc")).toHaveCount(3);
    await expect(dialog.getByTestId("rna-fold-pair-row")).toHaveCount(3);
    await expect(dialog.getByTestId("rna-fold-base").first()).toHaveText("G");
    await expect(dialog.getByTestId("rna-fold-base").last()).toHaveText("C");
    await expect(dialog.getByTestId("rna-fold-pair-row").first()).toHaveAttribute("data-left", "1");
    await expect(dialog.getByTestId("rna-fold-pair-row").first()).toHaveAttribute(
      "data-right",
      "9",
    );
    await expect(dialog.getByTestId("rna-fold-pair-row").first()).toContainText("G");
    await expect(dialog.getByTestId("rna-fold-pair-row").first()).toContainText("C");
    await expect(dialog.getByTestId("rna-fold-error")).toHaveCount(0);

    expect(await documentFacts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
