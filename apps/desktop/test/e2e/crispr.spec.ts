import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
 * R7d CRISPR guide-design E2E.
 *
 * The whole flow runs against the real Electron renderer, the real core
 * authority and the real `@slapgene/science` `crispr-guide-finding` operation
 * called in-process by the renderer. The only seam is the documented
 * main-process open-dialog path provider. Both documents are temporary GenBank
 * files in the workspace, so no shipped fixture is modified and nothing is
 * added under `tests/ove`.
 *
 * The guide document is 129 bp and yields five forward and one reverse SpCas9
 * guide: a GC-balanced guide at position 1 (cut after base 17), a second at
 * position 39 (cut after base 55), a poly-T/high-GC guide at 72, two zero-GC
 * guides at 95 and 96, and the reverse-strand guide at position 42 (top-strand
 * span 42-61, cut after base 44).
 */
const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "r7d-crispr-e2e";

const GUIDE_RESIDUES =
  "GACGATCGATCGTAGCTAGC" +
  "TGG" +
  "AATTCGATCGATCGA" +
  "CCA" +
  "TTGCACTGATCGTAGCTAGG" +
  "AAAAAAAAAA" +
  "TTTTGCGCGCGCGCGCGCGC" +
  "TGG" +
  "ATATATATATATAATAAATA" +
  "TGG" +
  "GCTAGCTAGCTA";
/** Alternating A/C: no `NGG` on either strand, so no SpCas9 guide exists. */
const NO_PAM_RESIDUES = "AC".repeat(100);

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
  readonly guideTarget: string;
  readonly noPamTarget: string;
  readonly tsvTarget: string;
}

function genbank(name: string, residues: string): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    origin.push(
      `${String(index + 1).padStart(9)} ${residues.slice(index, index + 60).toLowerCase()}`,
    );
  }
  return [
    `LOCUS       ${name.padEnd(16)}${String(residues.length).padStart(11)} bp    DNA     linear SYN 12-NOV-2026`,
    "DEFINITION  R7d CRISPR guide-design probe.",
    "ACCESSION   .",
    "VERSION     .",
    "KEYWORDS    R7d.",
    "SOURCE      synthetic construct",
    "  ORGANISM  synthetic construct",
    "COMMENT     Synthetic sequence with known SpCas9 guides on both strands.",
    "FEATURES             Location/Qualifiers",
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-r7d-"));
  const guideTarget = path.join(root, "crispr_guides.gb");
  const noPamTarget = path.join(root, "crispr_no_pam.gb");
  const tsvTarget = path.join(root, "crispr_guides.tsv");
  writeFileSync(guideTarget, genbank("CRISPRGUIDE", GUIDE_RESIDUES));
  writeFileSync(noPamTarget, genbank("NOPAM", NO_PAM_RESIDUES));
  return {
    root,
    userDataDir: path.join(root, "user-data"),
    guideTarget,
    noPamTarget,
    tsvTarget,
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

async function openFile(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setNextOpenPath(app, target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(1);
}

async function openCrispr(page: Page): Promise<void> {
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const item = page
    .getByRole("menu", { name: "Tools menu" })
    .getByRole("menuitem", { name: "CRISPR Guide Design…" });
  await expect(item).toHaveAttribute("data-availability", "available");
  await item.click();
  await expect(page.getByTestId("crispr-dialog")).toBeVisible();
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

/** Facts the guide tool must leave untouched; choosing a row is not an edit. */
async function documentFacts(page: Page): Promise<DocumentFacts> {
  return {
    tabs: await page.getByTestId("document-tab").count(),
    name: await infoText(page, "info-document-name"),
    revision: await infoText(page, "info-document-revision"),
    dirty: await infoText(page, "info-document-dirty"),
    history: await infoText(page, "info-document-history"),
  };
}

async function rowPositions(page: Page): Promise<readonly string[]> {
  return page
    .getByTestId("crispr-row")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-position") ?? ""));
}

test("lists known guides on both strands, sorts, filters and selects without editing", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.guideTarget);
    const before = await documentFacts(page);
    expect(before.tabs).toBe(1);
    expect(before.revision).toBe("0");

    await openCrispr(page);
    const dialog = page.getByTestId("crispr-dialog");
    await expect(dialog.getByRole("heading", { name: "CRISPR Guide Design" })).toBeVisible();
    await expect(dialog.getByTestId("crispr-document")).toContainText("whole document");
    await expect(dialog.getByTestId("crispr-document")).toContainText("129 bases");
    await expect(dialog.getByTestId("crispr-pam")).toHaveValue("NGG");
    await expect(dialog.getByTestId("crispr-guide-length")).toHaveValue("20");

    // Six guides: five forward, one reverse, with the operation's GC and the
    // cut convention at 3 bases from the PAM.
    await expect(dialog.getByTestId("crispr-row")).toHaveCount(6);
    const first = dialog.locator('[data-testid="crispr-row"][data-position="1"]');
    await expect(first).toHaveAttribute("data-strand", "+");
    await expect(first).toHaveAttribute("data-gc", "55");
    await expect(first).toHaveAttribute("data-cut", "17");
    await expect(first.getByTestId("crispr-select")).toHaveText("GACGATCGATCGTAGCTAGC");
    await expect(first).toContainText("TGG");

    const reverse = dialog.locator('[data-testid="crispr-row"][data-position="42"]');
    await expect(reverse).toHaveAttribute("data-strand", "-");
    await expect(reverse).toHaveAttribute("data-gc", "50");
    await expect(reverse).toHaveAttribute("data-cut", "44");
    await expect(reverse.getByTestId("crispr-select")).toHaveText("CCTAGCTACGATCAGTGCAA");

    const polyT = dialog.locator('[data-testid="crispr-row"][data-position="72"]');
    await expect(polyT).toHaveAttribute("data-gc", "80");
    await expect(polyT).toHaveAttribute("data-poly-t", "true");
    await expect(polyT).toHaveAttribute("data-efficacy", "0");
    await expect(dialog.locator('[data-testid="crispr-row"][data-position="95"]')).toHaveAttribute(
      "data-gc",
      "0",
    );

    // Default sort is efficacy total descending with a position tie-break.
    expect(await rowPositions(page)).toEqual(["1", "39", "42", "95", "96", "72"]);
    await expect(dialog.getByTestId("crispr-count")).toContainText("6 guides found");

    // The table action exists; whether it is enabled is the host's wiring
    // concern, and the zero-row refusal below is part of the dialog contract.
    await expect(dialog.getByTestId("crispr-export")).toBeVisible();

    // Position toggles: ascending first, then descending.
    await dialog.getByTestId("crispr-sort-position").click();
    expect(await rowPositions(page)).toEqual(["1", "39", "42", "72", "95", "96"]);
    await dialog.getByTestId("crispr-sort-position").click();
    expect(await rowPositions(page)).toEqual(["96", "95", "72", "42", "39", "1"]);
    await dialog.getByTestId("crispr-sort-efficacy").click();
    expect(await rowPositions(page)).toEqual(["1", "39", "42", "95", "96", "72"]);

    // Filters: minimum GC, strand, hide poly-T and the spacer search.
    await dialog.getByTestId("crispr-min-gc").fill("60");
    await expect(dialog.getByTestId("crispr-row")).toHaveCount(1);
    await expect(dialog.getByTestId("crispr-row")).toHaveAttribute("data-position", "72");
    await dialog.getByTestId("crispr-min-gc").fill("0");

    await dialog.getByTestId("crispr-strand-filter").selectOption("-");
    await expect(dialog.getByTestId("crispr-row")).toHaveCount(1);
    await expect(dialog.getByTestId("crispr-row")).toHaveAttribute("data-position", "42");
    await dialog.getByTestId("crispr-strand-filter").selectOption("all");

    await dialog.getByTestId("crispr-hide-poly-t").check();
    await expect(dialog.getByTestId("crispr-row")).toHaveCount(5);
    await expect(dialog.locator('[data-testid="crispr-row"][data-poly-t="true"]')).toHaveCount(0);
    await dialog.getByTestId("crispr-hide-poly-t").uncheck();

    await dialog.getByTestId("crispr-search").fill("cctag");
    await expect(dialog.getByTestId("crispr-row")).toHaveCount(1);
    await expect(dialog.getByTestId("crispr-row")).toHaveAttribute("data-position", "42");
    await dialog.getByTestId("crispr-search").fill("");
    await expect(dialog.getByTestId("crispr-row")).toHaveCount(6);

    // Export runs through the real main save path. The file mirrors the table:
    // same header, same formatted cells, same order, one trailing newline, and
    // the document revision/History never change.
    await setNextSavePath(app, workspace.tsvTarget);
    await dialog.getByTestId("crispr-export").click();
    await expect.poll(() => existsSync(workspace.tsvTarget)).toBe(true);
    const tsvLines = readFileSync(workspace.tsvTarget, "utf8").split("\n");
    expect(tsvLines[0]).toBe(
      "Spacer\tPAM\tPosition\tStrand\tGC %\tPoly-T\tEfficacy\tGC score\tPoly-T penalty\tSeed\tPAM-proximal\tSelf-complement\tHomopolymer",
    );
    const screenRow = await dialog
      .locator('[data-testid="crispr-row"]')
      .first()
      .locator("td")
      .allTextContents();
    expect(screenRow[2]).toBe("1");
    expect(tsvLines[1]?.split("\t")).toEqual(screenRow.map((cell) => cell.trim()));
    expect(tsvLines[tsvLines.length - 1]).toBe("");
    expect(await documentFacts(page)).toEqual(before);

    // Choosing a row writes a core selection only; the scope and table stay.
    await dialog
      .locator('[data-testid="crispr-row"][data-position="39"]')
      .getByTestId("crispr-select")
      .click();
    await expect(page.getByTestId("info-selection-length")).toHaveText("20");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 38–58");
    await expect(dialog.getByTestId("crispr-row")).toHaveCount(6);
    await expect(dialog.getByTestId("crispr-count")).toContainText("6 guides found");
    await expect(dialog.getByTestId("crispr-selected")).toContainText("top-strand bases 39–58");
    await expect(dialog.getByTestId("crispr-cut")).toContainText(
      "Cut after top-strand base 55 (between bases 55 and 56), 3 bases from the PAM",
    );

    // A guide outside the just-written selection is still listed and selectable.
    await dialog
      .locator('[data-testid="crispr-row"][data-position="42"]')
      .getByTestId("crispr-select")
      .click();
    await expect(page.getByTestId("info-selection-length")).toHaveText("20");
    await expect(page.getByTestId("info-selection-list")).toContainText("range 41–61");
    await expect(dialog.getByTestId("crispr-row")).toHaveCount(6);
    await expect(dialog.getByTestId("crispr-cut")).toContainText(
      "Cut after top-strand base 44 (between bases 44 and 45), 3 bases from the PAM",
    );

    // The cut convention is defined once, in the UI, including which top-strand
    // nick is reported and why a reverse guide's cut stays inside the spacer.
    await expect(dialog.getByTestId("crispr-cut-convention")).toContainText(
      "3 bases from the PAM into the spacer",
    );
    await expect(dialog.getByTestId("crispr-cut-convention")).toContainText("top-strand nick");
    await expect(dialog.getByTestId("crispr-cut-convention")).toContainText("RuvC");
    await expect(dialog.getByTestId("crispr-cut-convention")).toContainText("HNH");
    await expect(dialog.getByTestId("crispr-cut-convention")).toContainText("inside the spacer");

    // Invalid PAM is refused by the operation's own named diagnostic.
    await dialog.getByTestId("crispr-pam").fill("NGGU");
    await expect(dialog.getByTestId("crispr-error-code")).toHaveText("science.crispr.invalid-pam");
    await expect(dialog.getByTestId("crispr-error")).toContainText("IUPAC");
    await expect(dialog.getByTestId("crispr-table")).toHaveCount(0);
    await dialog.getByTestId("crispr-pam").fill("NGG");
    await expect(dialog.getByTestId("crispr-row")).toHaveCount(6);

    // An out-of-range guide length is the operation's schema diagnostic.
    await dialog.getByTestId("crispr-guide-length").fill("0");
    await expect(dialog.getByTestId("crispr-error-code")).toHaveText("science.invalid-parameters");
    await expect(dialog.getByTestId("crispr-parameter-hint")).toContainText(
      "whole number from 1 to 100",
    );
    await dialog.getByTestId("crispr-guide-length").fill("20");
    await expect(dialog.getByTestId("crispr-row")).toHaveCount(6);

    // Honesty: the score is a heuristic and off-target scanning is unavailable.
    await expect(dialog.getByTestId("crispr-unavailable")).toContainText(
      "legacy simplified heuristic",
    );
    await expect(dialog.getByTestId("crispr-unavailable")).toContainText("not measured activity");
    await expect(dialog.getByTestId("crispr-unavailable")).toContainText("Unavailable");
    await expect(dialog.getByTestId("crispr-unavailable")).toContainText("Cas-OFFinder");
    await expect(dialog.getByTestId("crispr-unavailable")).toContainText("Owner");
    await expect(dialog.getByTestId("crispr-unavailable")).toContainText("No guide ordering");
    await expect(dialog.getByTestId("crispr-unavailable")).toContainText(
      "circular origin is not wrapped",
    );

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // Restore a whole-document selection from the real Edit menu, then reopen:
    // the dialog folds that selection and finds the same six guides.
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await page
      .getByRole("menu", { name: "Edit menu" })
      .getByRole("menuitem", { name: "Select All" })
      .click();
    await expect(page.getByTestId("info-selection-length")).toHaveText("129");
    await openCrispr(page);
    await expect(page.getByTestId("crispr-dialog").getByTestId("crispr-document")).toContainText(
      "selection 1–129",
    );
    await expect(page.getByTestId("crispr-row")).toHaveCount(6);

    // Choosing a row never changed the document, revision, dirty state or History.
    expect(await documentFacts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("renders an explicit empty state for a document with no PAM site", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launchApp(workspace);
  try {
    await openFile(page, app, workspace.noPamTarget);
    const before = await documentFacts(page);
    await openCrispr(page);
    const dialog = page.getByTestId("crispr-dialog");
    await expect(dialog.getByTestId("crispr-document")).toContainText("200 bases");
    await expect(dialog.getByTestId("crispr-count")).toContainText("0 guides found");
    await expect(dialog.getByTestId("crispr-empty")).toContainText("No guide");
    await expect(dialog.getByTestId("crispr-empty")).toContainText("no NGG PAM site");
    await expect(dialog.getByTestId("crispr-table")).toHaveCount(0);
    await expect(dialog.getByTestId("crispr-filtered-empty")).toHaveCount(0);
    await expect(dialog.getByTestId("crispr-export")).toBeDisabled();
    await expect(dialog.getByTestId("crispr-export-reason")).toContainText("no rows to export");
    expect(await documentFacts(page)).toEqual(before);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
