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
 * Codon usage, codon optimisation and reverse translation E2E.
 *
 * The flow runs against the real Electron renderer and the real
 * `@slapgene/science` `codon-usage`, `translation` and `codon-optimisation`
 * operations called in-process by the renderer. The only seam is the documented
 * main-process open-dialog path provider. The fixture is a temporary 13 bp
 * GenBank file whose frame-1 reading is ATG GCC GCA TAA plus one trailing G, so
 * the frame, the trailing-base report and the changed-codon table are all
 * observable in one small document. No shipped fixture is modified.
 *
 * The 13 bp sequence is named `codon_probe.gb` in the temporary workspace:
 * - frame 1: ATG GCC GCA TAA, trailing G;
 * - frame 2: TGG CCG CAT AAG, no trailing base;
 * - uniform optimisation: ATG GCT GCT TAA, two changed codons, protein MAA*;
 * - reverse translation of MAA*: ATG GCT GCT TAA, 12 bp.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "g13a-codon-e2e";
const PROBE = "ATGGCCGCATAAG";
const PROBE_NAME = "codon_probe.gb";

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
  readonly target: string;
}

function genbank(name: string, residues: string): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     linear SYN 14-NOV-2026`,
    "DEFINITION  G13a codon usage and optimisation probe.",
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    G13a.",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "COMMENT     Synthetic sequence with one trailing base in frame 1.",
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-g13a-codon-"));
  const target = path.join(root, PROBE_NAME);
  writeFileSync(target, genbank("CODONPROBE", PROBE));
  return { root, userDataDir: path.join(root, "user-data"), target };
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

async function info(page: Page, testId: string): Promise<string> {
  const locator = page.getByTestId(testId);
  if ((await locator.count()) === 0) return "absent";
  return (await locator.first().textContent())?.trim() ?? "";
}

async function chooseToolsCommand(page: Page, label: string): Promise<void> {
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Tools menu" })
    .getByRole("menuitem", { name: label });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
}

function pane(page: Page): Locator {
  return page.locator('[data-testid="workspace-pane"][data-pane-id="primary"]');
}

async function openView(page: Page, label: "Sequence" | "History"): Promise<void> {
  await pane(page).getByRole("tab", { name: label, exact: true }).click();
}

async function firstRowText(page: Page): Promise<string> {
  const text = await page
    .locator('.ove-surface--active[data-panel="sequence"] .rowViewTextContainer')
    .first()
    .textContent();
  return (text ?? "").replace(/\s+/gu, "");
}

test("shows codon usage by frame and applies one optimisation edit with one undo", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    await expect(page.getByTestId("info-document-length")).toHaveText("13 bp");
    const revisionBefore = Number(await info(page, "info-document-revision"));
    const historyBefore = Number(await info(page, "info-document-history"));
    expect(historyBefore).toBe(0);

    await chooseToolsCommand(page, "Codon Usage…");
    const usage = page.getByTestId("codon-usage-dialog");
    await expect(usage).toBeVisible();
    await expect(usage.getByTestId("codon-usage-document")).toContainText("13 bp");
    await expect(usage.getByTestId("codon-usage-genetic-table")).toHaveText("1 (Standard)");
    await expect(usage.getByTestId("codon-usage-frame")).toHaveValue("1");
    await expect(usage.getByTestId("codon-usage-cai")).toHaveText("1.0000");
    await expect(usage.getByTestId("codon-usage-codon-count")).toHaveText("4");
    await expect(usage.getByTestId("codon-usage-table-name")).toHaveText("uniform");
    // The codon table must receive its own stylesheet rules. A missing closing
    // brace in styles.css would nest them under the enzyme swatch and leave the
    // table at the browser default border model.
    await expect(usage.getByTestId("codon-usage-table")).toHaveCSS("border-collapse", "collapse");

    // Frame 1 leaves the final G outside the last codon; it is reported, not
    // dropped, and the three sense codons plus the stop are counted.
    const trailing = usage.getByTestId("codon-usage-trailing");
    await expect(trailing).toHaveAttribute("data-bases", "G");
    await expect(trailing).toHaveAttribute("data-count", "1");
    await expect(trailing).toContainText("1 trailing base");
    await expect(trailing).toContainText("position 13");

    const alanine = usage.getByTestId("codon-usage-row").filter({ hasText: "GCC" });
    await expect(alanine).toHaveAttribute("data-residue", "A");
    await expect(alanine).toHaveAttribute("data-count", "1");
    await expect(alanine).toHaveAttribute("data-frequency", "0.5");
    await expect(usage.getByTestId("codon-usage-row").filter({ hasText: "TAA" })).toHaveCount(1);

    // Frame 2 reads the same document with one leading base and no trailing.
    // The change is dispatched and the table read in one task, so a result
    // rendered for frame 1 under the new frame label would still be present.
    const staleRows = await page.evaluate(() => {
      const select = document.querySelector('[data-testid="codon-usage-frame"]');
      if (!(select instanceof HTMLSelectElement)) return true;
      select.value = "2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      return document.querySelector('[data-testid="codon-usage-row"][data-codon="ATG"]') !== null;
    });
    expect(staleRows, "frame 1 rows under the frame 2 control").toBe(false);
    await expect(usage.getByTestId("codon-usage-frame")).toHaveValue("2");
    await expect(usage.getByTestId("codon-usage-no-trailing")).toBeVisible();
    await expect(usage.getByTestId("codon-usage-trailing")).toHaveCount(0);
    await expect(usage.getByTestId("codon-usage-codon-count")).toHaveText("4");
    await expect(usage.getByTestId("codon-usage-row").filter({ hasText: "TGG" })).toHaveCount(1);

    // Frame 3 leaves two bases; both positions are reported, not just the
    // first one.
    await usage.getByTestId("codon-usage-frame").selectOption("3");
    await expect
      .poll(async () => usage.getByTestId("codon-usage-trailing").getAttribute("data-bases"))
      .toBe("AG");
    await expect(usage.getByTestId("codon-usage-trailing")).toHaveAttribute("data-count", "2");
    await expect(usage.getByTestId("codon-usage-trailing")).toContainText("positions 12–13");
    await expect(usage.getByTestId("codon-usage-codon-count")).toHaveText("3");
    await page.keyboard.press("Escape");
    await expect(usage).toHaveCount(0);

    await chooseToolsCommand(page, "Optimise Codons…");
    const optimisation = page.getByTestId("codon-optimisation-dialog");
    await expect(optimisation).toBeVisible();
    await expect(optimisation.getByTestId("codon-optimisation-target")).toHaveValue("uniform");
    await expect(optimisation.getByTestId("codon-optimisation-changed")).toHaveText("2");
    const invariant = optimisation.getByTestId("codon-optimisation-invariant");
    await expect(invariant).toHaveAttribute("data-protein", "MAA*");
    await expect(invariant).toContainText("amino-acid sequence is preserved");

    const changes = optimisation.getByTestId("codon-change-row");
    await expect(changes).toHaveCount(2);
    await expect(changes.nth(0)).toHaveAttribute("data-position", "4");
    await expect(changes.nth(0)).toHaveAttribute("data-from", "GCC");
    await expect(changes.nth(0)).toHaveAttribute("data-to", "GCT");
    await expect(changes.nth(0)).toHaveAttribute("data-amino-acid", "A");
    await expect(changes.nth(1)).toHaveAttribute("data-position", "7");
    await expect(changes.nth(1)).toHaveAttribute("data-from", "GCA");
    await expect(changes.nth(1)).toHaveAttribute("data-to", "GCT");

    await optimisation.getByTestId("codon-apply").click();
    await expect(optimisation).toHaveCount(0);

    // One replacement event follows the lazy v2 root event, with one molecular
    // revision and the trailing base untouched.
    await expect
      .poll(async () => info(page, "info-document-revision"), { message: "apply revision" })
      .toBe(String(revisionBefore + 1));
    await expect
      .poll(async () => info(page, "info-document-history"), { message: "apply history" })
      .toBe(String(historyBefore + 2));
    await openView(page, "Sequence");
    await expect
      .poll(async () => firstRowText(page), { message: "optimised sequence" })
      .toContain("ATGGCTGCTTAAG");

    await openView(page, "History");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels.map((label) => label.trim())).toContain("Replace 13 bp with 13 bp at 0");

    // One undo restores the pre-optimisation residues and records its own node.
    await page.keyboard.press("Control+z");
    await expect
      .poll(async () => info(page, "info-document-revision"), { message: "undo revision" })
      .toBe(String(revisionBefore + 2));
    await expect
      .poll(async () => info(page, "info-document-history"), { message: "undo history" })
      .toBe(String(historyBefore + 3));
    await openView(page, "Sequence");
    await expect
      .poll(async () => firstRowText(page), { message: "undone sequence" })
      .toContain("ATGGCCGCATAAG");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("reverse translates a pasted protein into a new DNA document with the exact codons", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    await expect(page.getByTestId("info-document-length")).toHaveText("13 bp");

    await chooseToolsCommand(page, "Reverse Translate…");
    const dialog = page.getByTestId("reverse-translate-dialog");
    await expect(dialog).toBeVisible();
    // The open document is DNA with no translations, so pasted amino acids is
    // the only provable source. Lower case and a newline are formatting.
    await expect(dialog.getByTestId("reverse-translate-source")).toHaveValue("pasted");
    await dialog.getByTestId("reverse-translate-pasted").fill(" maa*\n");

    await expect(dialog.getByTestId("reverse-translate-protein-length")).toHaveText("4");
    await expect(dialog.getByTestId("reverse-translate-table")).toHaveText("uniform");
    await expect(dialog.getByTestId("reverse-translate-dna-length")).toHaveText("12 bp");
    await expect(dialog.getByTestId("reverse-translate-first-codon")).toHaveText("ATG");
    await expect(dialog.getByTestId("reverse-translate-last-codon")).toHaveText("TAA");
    await expect(dialog.getByTestId("reverse-translate-cai")).toHaveText("1.0000");

    // One row per residue, each codon the science chose from the uniform table.
    const codons = dialog.getByTestId("reverse-translate-codon-row");
    await expect(codons).toHaveCount(4);
    await expect(codons.nth(0)).toHaveAttribute("data-residue", "M");
    await expect(codons.nth(0)).toHaveAttribute("data-codon", "ATG");
    await expect(codons.nth(1)).toHaveAttribute("data-residue", "A");
    await expect(codons.nth(1)).toHaveAttribute("data-codon", "GCT");
    await expect(codons.nth(1)).toHaveAttribute("data-frequency", "0.25");
    await expect(codons.nth(3)).toHaveAttribute("data-residue", "*");
    await expect(codons.nth(3)).toHaveAttribute("data-codon", "TAA");

    await expect(dialog.getByTestId("reverse-translate-mode-new-document")).toBeChecked();
    await dialog.getByTestId("reverse-translate-name").fill("reverse probe");
    await dialog.getByTestId("reverse-translate-apply").click();
    await expect(dialog).toHaveCount(0);

    // The create channel made a second document, it is active, and its whole
    // sequence is the twelve bases the table chose.
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await expect(
      page.getByTestId("document-tab").filter({ hasText: "reverse probe" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("info-document-length")).toHaveText("12 bp");
    await expect(page.getByTestId("info-document-revision")).toHaveText("0");
    // A created document starts with its root History node and no edit.
    await expect(page.getByTestId("info-document-history")).toHaveText("1");
    await openView(page, "Sequence");
    await expect
      .poll(async () => firstRowText(page), { message: "created sequence" })
      .toBe("ATGGCTGCTTAA");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("inserts reverse-translated codons at the selected range with one revision and one undo", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.target);
    const revisionBefore = Number(await info(page, "info-document-revision"));
    const historyBefore = Number(await info(page, "info-document-history"));
    expect(historyBefore).toBe(0);

    // One whole-molecule range is the insert anchor: the codons land before
    // base 1 and nothing is replaced.
    await openView(page, "Sequence");
    await page.keyboard.press("Control+a");
    await expect(page.getByTestId("info-selection-spans")).toHaveText("1");
    await expect(page.getByTestId("info-selection-length")).toHaveText("13");

    await chooseToolsCommand(page, "Reverse Translate…");
    const dialog = page.getByTestId("reverse-translate-dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("reverse-translate-pasted").fill("MAA*");
    await expect(dialog.getByTestId("reverse-translate-dna-length")).toHaveText("12 bp");
    await dialog.getByTestId("reverse-translate-mode-insert").check();
    await expect(dialog.getByTestId("reverse-translate-anchor")).toContainText(
      "Insert 12 bp before base 1",
    );

    await dialog.getByTestId("reverse-translate-apply").click();
    await expect(dialog).toHaveCount(0);

    // One insert event follows the lazy v2 root event: one revision and the DNA
    // block at offset 0, with the original sequence untouched after it.
    await expect
      .poll(async () => info(page, "info-document-revision"), { message: "insert revision" })
      .toBe(String(revisionBefore + 1));
    await expect
      .poll(async () => info(page, "info-document-history"), { message: "insert history" })
      .toBe(String(historyBefore + 2));
    await openView(page, "Sequence");
    await expect
      .poll(async () => firstRowText(page), { message: "inserted sequence" })
      .toContain("ATGGCTGCTTAAATGGCCGCATAAG");

    await openView(page, "History");
    const labels = await page.getByTestId("history-label").allTextContents();
    expect(labels.map((label) => label.trim())).toContain("Insert 12 bp at 0");

    // One undo restores the exact pre-insert sequence.
    await page.keyboard.press("Control+z");
    await expect
      .poll(async () => info(page, "info-document-revision"), { message: "undo revision" })
      .toBe(String(revisionBefore + 2));
    await expect
      .poll(async () => info(page, "info-document-history"), { message: "undo history" })
      .toBe(String(historyBefore + 3));
    await openView(page, "Sequence");
    await expect
      .poll(async () => firstRowText(page), { message: "undone sequence" })
      .toBe("ATGGCCGCATAAG");
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
