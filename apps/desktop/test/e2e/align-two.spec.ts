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
 * Align Two Sequences E2E.
 *
 * The whole flow runs against the real Electron renderer, the real core
 * authority and the real `@slapgene/science` `pairwise-alignment` operation
 * called in-process by the renderer. The only seam is the documented
 * main-process open-dialog path provider. Three temporary documents are written
 * outside the repo, so no shipped fixture is modified and nothing is added under
 * `tests/ove`.
 *
 * The DNA pair is known by construction: PAIR_B is PAIR_A with one substitution
 * (0-based index 21, `T` to `A`) and the two bases at 0-based 30..31 deleted.
 * The global alignment of the pair therefore has 36 matches, 1 mismatch at
 * 1-based column 22, 2 gap columns, a score of 70.4 and an identity of 36/39.
 *
 * The two-document mixed DNA/protein refusal cannot be driven here: the pinned
 * OVE adapter projects DNA only (`packages/ove-adapter/src/projection.ts:111`),
 * so opening a protein document throws before any dialog exists, and the create
 * channel refuses a new protein document by design. The mixed-pair guard is
 * therefore covered by `test/unit/align-two-model.test.ts` (both refusal codes,
 * a protein-vs-protein alignment and a stub engine proving no engine call),
 * while this spec proves the reachable refusals: a blank paste
 * (`align.empty-input`) and a protein sequence pasted into a DNA pair, which
 * the science input schema refuses as `science.invalid-residues` instead of
 * coercing it into DNA.
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "align-two-e2e";

const DNA_A = "ATGGCGATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG";
const DNA_B = "ATGGCGATTGTAATGGGCCGCAGAAAGGGTCCGATAG";
const GAPPED_A = "ATGGCGATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG";
const GAPPED_B = "ATGGCGATTGTAATGGGCCGCAGAAAGGGT--CCGATAG";
const PROTEIN = "MKTAYIAKQRQISFVKSHFSRQLEERLGLIEVQ";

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
  readonly targetA: string;
  readonly targetB: string;
}

function genbank(name: string, residues: string): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     linear SYN 13-NOV-2026`,
    "DEFINITION  Align Two Sequences probe.",
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    Align Two Sequences.",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-align-two-"));
  const targetA = path.join(root, "pair_a.gb");
  const targetB = path.join(root, "pair_b.gb");
  writeFileSync(targetA, genbank("PAIR_A", DNA_A));
  writeFileSync(targetB, genbank("PAIR_B", DNA_B));
  return { root, userDataDir: path.join(root, "user-data"), targetA, targetB };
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
  tabs: number,
): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(tabs);
}

async function selectTab(page: Page, name: string): Promise<void> {
  await page.getByTestId("document-tab").filter({ hasText: name }).click();
  await expect(page.getByTestId("info-document-name")).toHaveText(name);
}

async function openAlignTwo(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Tools menu" })
    .getByRole("menuitem", { name: "Align Two Sequences…" });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("align-two-dialog")).toBeVisible();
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

/** Facts the alignment must leave untouched; aligning is not an edit. */
async function documentFacts(page: Page): Promise<DocumentFacts> {
  return {
    tabs: await page.getByTestId("document-tab").count(),
    name: await infoText(page, "info-document-name"),
    revision: await infoText(page, "info-document-revision"),
    dirty: await infoText(page, "info-document-dirty"),
    history: await infoText(page, "info-document-history"),
  };
}

test("aligns two DNA documents, reports the operation's numbers and leaves both untouched", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    // PAIR_A opens last, so it is the active document and Sequence A.
    await openFile(page, app, workspace.targetB, 1);
    await openFile(page, app, workspace.targetA, 2);
    await expect(page.getByTestId("info-document-name")).toHaveText("PAIR_A");

    const factsA = await documentFacts(page);
    expect(factsA.revision).toBe("0");
    expect(factsA.dirty).toBe("saved");
    await selectTab(page, "PAIR_B");
    const factsB = await documentFacts(page);
    expect(factsB.revision).toBe("0");
    expect(factsB.dirty).toBe("saved");
    await selectTab(page, "PAIR_A");

    await openAlignTwo(page);
    const dialog = page.getByTestId("align-two-dialog");
    await expect(dialog.getByRole("heading", { name: "Align Two Sequences" })).toBeVisible();
    await expect(dialog.getByTestId("align-two-first")).toContainText("PAIR_A");
    await expect(dialog.getByTestId("align-two-first")).toContainText("DNA, 39 bp");
    await expect(dialog.getByTestId("align-two-mode-local")).toBeChecked();
    await expect(dialog.getByTestId("align-two-second-source")).toBeVisible();
    // The default second sequence is the same-molecule document, not the open
    // protein, so opening the dialog never starts on a refused pair.
    await expect(
      dialog.getByTestId("align-two-second-source").locator("option:checked"),
    ).toHaveText(/PAIR_B/);

    await dialog.getByTestId("align-two-mode-global").click();
    await dialog.getByTestId("align-two-run").click();

    // The operation's own numbers, asserted both as display text and raw values.
    await expect(dialog.getByTestId("align-two-identity")).toHaveText("92.3%");
    await expect(dialog.getByTestId("align-two-identity")).toHaveAttribute(
      "data-identity",
      "0.9230769230769231",
    );
    await expect(dialog.getByTestId("align-two-score")).toHaveText("70.4");
    await expect(dialog.getByTestId("align-two-score")).toHaveAttribute("data-score", "70.4");
    await expect(dialog.getByTestId("align-two-gaps")).toHaveText("2");
    await expect(dialog.getByTestId("align-two-columns")).toHaveText("39");
    await expect(dialog.getByTestId("align-two-mismatches")).toHaveText("1");
    await expect(dialog.getByTestId("align-two-covered-a")).toHaveText("39");
    await expect(dialog.getByTestId("align-two-covered-b")).toHaveText("37");
    await expect(dialog.getByTestId("align-two-mode-result")).toHaveText("Global");

    // The block is the returned gapped pair, and the known mismatch column is
    // the only highlighted mismatch; the two gap columns are indels instead.
    const rowA = dialog.getByTestId("align-two-row-a");
    const rowB = dialog.getByTestId("align-two-row-b");
    await expect(rowA.locator('[data-kind="match"]')).toHaveCount(36);
    await expect(rowA.locator('[data-kind="mismatch"]')).toHaveCount(1);
    await expect(rowA.locator('[data-kind="indel"]')).toHaveCount(2);
    const mismatchA = rowA.locator('[data-kind="mismatch"]');
    await expect(mismatchA).toHaveAttribute("data-column", "22");
    await expect(mismatchA).toHaveText("T");
    await expect(mismatchA).toHaveClass(/align-two-column--mismatch/);
    await expect(rowB.locator('[data-kind="mismatch"]')).toHaveAttribute("data-column", "22");
    await expect(rowB.locator('[data-kind="mismatch"]')).toHaveText("A");
    const rowTexts = await dialog
      .getByTestId("align-two-block")
      .locator(".align-two-row")
      .evaluateAll((rows) => rows.map((row) => (row.textContent ?? "").trim()));
    expect(rowTexts).toEqual([GAPPED_A, expect.stringContaining("|||"), GAPPED_B]);
    expect(rowTexts[0]).toBe(GAPPED_A);
    expect(rowTexts[2]).toBe(GAPPED_B);

    // Copy carries the whole block, not the shown slice.
    await dialog.getByTestId("align-two-copy").click();
    await expect(dialog.getByTestId("align-two-copy-status")).toHaveText("Aligned block copied.");
    const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
    const copiedLines = copied.split("\n");
    expect(copiedLines[0]).toBe(
      "; Align Two Sequences global: score 70.4, identity 92.3%, gaps 2, mismatches 1, columns 39",
    );
    expect(copiedLines).toContain("A PAIR_A");
    expect(copiedLines).toContain(GAPPED_A);
    expect(copiedLines).toContain("B PAIR_B");
    expect(copiedLines).toContain(GAPPED_B);
    expect(copiedLines[3]?.charAt(21)).toBe("x");

    // Switching back to local re-runs the operation in the other mode.
    await dialog.getByTestId("align-two-mode-local").click();
    await dialog.getByTestId("align-two-run").click();
    await expect(dialog.getByTestId("align-two-mode-result")).toHaveText("Local");
    await expect(dialog.getByTestId("align-two-identity")).toHaveText("92.3%");

    // A blank paste is an empty input, a pasted copy of PAIR_B aligns, and a
    // protein sequence pasted into a DNA pair is refused by the science input
    // schema rather than coerced into DNA.
    await dialog.getByTestId("align-two-second-source").selectOption("paste");
    await dialog.getByTestId("align-two-paste").fill(" \n\t ");
    await dialog.getByTestId("align-two-run").click();
    await expect(dialog.getByTestId("align-two-error-code")).toHaveText("align.empty-input");
    await expect(dialog.getByTestId("align-two-summary")).toHaveCount(0);
    await dialog.getByTestId("align-two-mode-global").click();
    await dialog.getByTestId("align-two-paste").fill(DNA_B);
    await dialog.getByTestId("align-two-run").click();
    await expect(dialog.getByTestId("align-two-identity")).toHaveText("92.3%");
    await expect(dialog.getByTestId("align-two-score")).toHaveText("70.4");
    await dialog.getByTestId("align-two-paste").fill(PROTEIN);
    await dialog.getByTestId("align-two-run").click();
    await expect(dialog.getByTestId("align-two-error-code")).toHaveText("science.invalid-residues");
    await expect(dialog.getByTestId("align-two-error")).toContainText(
      "is not in the dna IUPAC alphabet",
    );
    await expect(dialog.getByTestId("align-two-summary")).toHaveCount(0);
    await expect(dialog.getByTestId("align-two-row-a")).toHaveCount(0);

    // Honesty: the scope limits and the read-only rule are stated.
    await expect(dialog.getByTestId("align-two-readonly")).toContainText("read-only");
    await expect(dialog.getByTestId("align-two-limits")).toContainText("pairwise alignment only");
    await expect(dialog.getByTestId("align-two-limits")).toContainText("semi-global");
    await expect(dialog.getByTestId("align-two-limits")).toContainText("Mixed molecule types");
    await expect(dialog.getByTestId("align-two-limits")).toContainText(
      "read as the active document",
    );
    await expect(dialog.getByTestId("align-two-limits")).toContainText("linear residue string");

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    expect(await documentFacts(page)).toEqual(factsA);
    await selectTab(page, "PAIR_B");
    expect(await documentFacts(page)).toEqual(factsB);
    await selectTab(page, "PAIR_A");
    expect(await documentFacts(page)).toEqual(factsA);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
